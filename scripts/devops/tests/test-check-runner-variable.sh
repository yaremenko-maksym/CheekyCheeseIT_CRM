#!/usr/bin/env bash
# test-check-runner-variable.sh — proves scripts/devops/check-runner-variable.py goes RED on
# a job whose runs-on is not one of the two runner-variable forms, on a CI_RUNNER job that
# uses a secret (step, job, workflow level) or has write permissions or no permissions
# block, on a job that names a GitHub Environment (§M2), on a reusable-workflow call, on
# YAML it does not read (anchors, aliases, quoted or spaced keys), and on a stale allow-list entry; GREEN on correct workflows; exit 2 when it
# read no job;
# and GREEN on the real repository with a non-zero job count (task-audit-hardening §M1).
set -u
SELF_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$SELF_DIR/lib/harness.sh"

GUARD="check-runner-variable.py"
WS="$(guard_test_workspace)"
trap 'rm -rf "$WS"' EXIT

V="\${{ vars.CI_RUNNER || 'ubuntu-latest' }}"
T="\${{ vars.CI_RUNNER_TRUSTED || 'ubuntu-latest' }}"

# The two allow-listed jobs and the guard tests that pin their literal runs-on line.
ALLOWED_DEPLOY="name: Deploy
on: [push]
jobs:
  smoke:
    runs-on: ubuntu-latest
    permissions:
      contents: read
    steps:
      - run: echo smoke
"
ALLOWED_DRILL="name: Drill
on: [push]
jobs:
  drill:
    runs-on: ubuntu-latest
    permissions:
      contents: read
    steps:
      - run: echo \${{ secrets.DRILL_KEY }}
"

# $1 = case name, $2 = ci.yml content ("" = no ci.yml). Prints the fake repo root.
make_case() {
  local root="$WS/$1"
  guard_test_fake_repo "$root" "$GUARD"
  mkdir -p "$root/scripts/devops/tests"
  printf '%s' "$ALLOWED_DEPLOY" >"$root/.github/workflows/deploy.yml"
  printf '%s' "$ALLOWED_DRILL" >"$root/.github/workflows/restore-drill.yml"
  printf 'pins:\nruns-on: ubuntu-latest\n' >"$root/scripts/devops/tests/test-check-post-deploy-smoke.sh"
  printf 'pins:\nruns-on: ubuntu-latest\n' >"$root/scripts/devops/tests/test-check-backup-restore.sh"
  if [ -n "$2" ]; then printf '%s' "$2" >"$root/.github/workflows/ci.yml"; fi
  printf '%s' "$root"
}

run_guard() { python3 "$1/scripts/devops/$GUARD"; }
run_guard_status() {
  local rc
  run_guard "$1"
  rc=$?
  echo "EXIT=$rc"
  return "$rc"
}

# A ci.yml with one job: $1 = runs-on value, $2 = job body after runs-on, $3 = workflow-level lines.
one_job() {
  printf 'name: CI\non: [push]\n%sjobs:\n  build:\n    runs-on: %s\n%s' "${3:-}" "$1" "$2"
}
READ='    permissions:
      contents: read
    steps:
      - run: echo ok
'

echo "== test-check-runner-variable.sh =="
echo

# ── green ──────────────────────────────────────────────────────────────────────
GOOD="name: CI
on:
  push:
    paths: ['**/*.md', docs/**]
  schedule:
    - cron: '*/5 * * * *'
jobs:
  test:
    runs-on: $V # a trailing comment is allowed
    permissions:
      contents: read
    steps:
      - run: test -n x && echo \${{ secrets.GITHUB_TOKEN }} \${{ github.token }}
      - run: |
          echo *star &amp && true
          - *not-an-alias
          \"uses\": shell text
          runs-on : shell text
        env:
          A: b
  build24:
    runs-on: \${{ vars.CI_RUNNER || 'ubuntu-24.04' }}
    permissions: { contents: read, actions: none }
    steps:
      - run: echo ok
  release:
    runs-on: $T
    permissions:
      contents: write
    steps:
      - run: echo \${{ secrets.NPM_TOKEN }}
  trusted-without-need:
    runs-on: \${{ vars.CI_RUNNER_TRUSTED || 'ubuntu-24.04' }}
    permissions: read-all
    steps:
      - run: echo ok
"
assert_green "both forms, GITHUB_TOKEN, ubuntu-24.04, a read-only flow mapping, &&, cron, globs, block text -> green" \
  --contains "Jobs read:              6" --contains "runs-on CI_RUNNER:         2" \
  --contains "runs-on CI_RUNNER_TRUSTED: 2" --contains "runs-on literal:           2" \
  -- run_guard "$(make_case good "$GOOD")"
# The job block replaces the workflow block, in both directions.
assert_green "CI_RUNNER: workflow write-all, job read-all -> green (the job block wins)" \
  --contains "OK: every job" \
  -- run_guard "$(make_case job-beats-wf "$(one_job "$V" "    permissions: read-all
    steps:
      - run: echo ok
" "permissions: write-all
")")"

# ── red: runs-on form ──────────────────────────────────────────────────────────
assert_red "literal runs-on, not allow-listed -> red" --contains "ci.yml:build: runs-on 'ubuntu-latest' is neither" \
  -- run_guard "$(make_case literal "$(one_job ubuntu-latest "$READ")")"
assert_red "variable form with another default -> red" --contains "is neither" \
  --contains "where <default> is 'ubuntu-latest' or 'ubuntu-24.04'" \
  -- run_guard "$(make_case other-default "$(one_job "\${{ vars.CI_RUNNER || 'ubuntu-22.04' }}" "$READ")")"
assert_red "another variable -> red" --contains "is neither" \
  -- run_guard "$(make_case other-var "$(one_job "\${{ vars.RUNNER || 'ubuntu-latest' }}" "$READ")")"
assert_red "multi-line runs-on (label list) -> red" --contains "runs-on '' is neither" \
  -- run_guard "$(make_case labels "$(one_job "" "      - self-hosted
$READ")")"
assert_red "two runs-on lines -> red" --contains "2 \`runs-on:\` lines" \
  -- run_guard "$(make_case two "$(one_job "$V" "    runs-on: $T
$READ")")"
assert_red "a job with no runs-on and no call -> red" --contains "0 \`runs-on:\` lines" \
  -- run_guard "$(make_case none "name: CI
on: [push]
jobs:
  build:
$READ")"
assert_red "a line under jobs: that is not a job -> red" --contains "is not a job this guard can read" \
  -- run_guard "$(make_case flow-job "name: CI
on: [push]
jobs:
  build: { runs-on: ubuntu-latest }
")"

# ── red: CI_RUNNER with a secret ───────────────────────────────────────────────
assert_red "CI_RUNNER + step-level secret -> red" --contains "ci.yml:build: uses a secret but runs on vars.CI_RUNNER" \
  -- run_guard "$(make_case step-secret "$(one_job "$V" "    permissions:
      contents: read
    steps:
      - env:
          K: \${{ secrets.API_KEY }}
        run: echo ok
")")"
assert_red "CI_RUNNER + job env secrets['X'] -> red" --contains "uses a secret" \
  -- run_guard "$(make_case index-secret "$(one_job "$V" "    env:
      K: \${{ secrets['API_KEY'] }}
$READ")")"
assert_red "CI_RUNNER + toJSON(secrets) -> red" --contains "uses a secret" \
  -- run_guard "$(make_case tojson "$(one_job "$V" "    env:
      ALL: \${{ toJSON(secrets) }}
$READ")")"
assert_red "CI_RUNNER + upper-case SECRETS.X -> red" --contains "uses a secret" \
  -- run_guard "$(make_case upper "$(one_job "$V" "    env:
      K: \${{ SECRETS.API_KEY }}
$READ")")"
assert_red "CI_RUNNER + secret on a '#' line inside a run block -> red" --contains "uses a secret" \
  -- run_guard "$(make_case run-comment "$(one_job "$V" "    permissions:
      contents: read
    steps:
      - run: |
          # \${{ secrets.API_KEY }}
          echo ok
")")"
assert_red "CI_RUNNER + workflow-level env secret before jobs: -> red" --contains "uses a secret" \
  -- run_guard "$(make_case wf-secret "$(one_job "$V" "$READ" "env:
  K: \${{ secrets.API_KEY }}
")")"
# $(...) strips the trailing newline of one_job, so the newline before `env:` is explicit:
# the env block must sit at the top level, after `jobs:`, not inside the job.
case_after="$(make_case wf-secret-after "$(one_job "$V" "$READ")"$'\n'"env:
  K: \${{ secrets.API_KEY }}
")"
assert_red "CI_RUNNER + workflow-level env secret after jobs: -> red" \
  --contains "ci.yml:build: uses a secret but runs on vars.CI_RUNNER" -- run_guard "$case_after"
assert_green "fixture: the env block after jobs: is at the top level" \
  -- grep -n '^env:$' "$case_after/.github/workflows/ci.yml"
assert_red "a job that names a GitHub Environment -> red (§M2)" \
  --contains "ci.yml:build: \`environment:\` is not used" \
  -- run_guard "$(make_case environment "$(one_job "$T" "    environment: production
$READ")")"
assert_red "an Environment in its object form -> red (§M2)" \
  --contains "ci.yml:build: \`environment:\` is not used" \
  -- run_guard "$(make_case environment-obj "$(one_job "$T" "    environment:
      name: production
$READ")")"
assert_red "a job that calls a reusable workflow -> red" \
  --contains "ci.yml:call: reusable workflow calls are not supported by this guard" \
  -- run_guard "$(make_case call "name: CI
on: [push]
jobs:
  call:
    uses: ./.github/workflows/reuse.yml
")"

# ── red: CI_RUNNER with write permissions ──────────────────────────────────────
assert_red "CI_RUNNER + job permissions block with write -> red" --contains "has write permissions" \
  -- run_guard "$(make_case job-write "$(one_job "$V" "    permissions:
      contents: read
      pull-requests: write
    steps:
      - run: echo ok
")")"
assert_red "CI_RUNNER + workflow permissions write-all -> red" --contains "has write permissions" \
  -- run_guard "$(make_case wf-write-all "$(one_job "$V" "    steps:
      - run: echo ok
" "permissions: write-all
")")"
assert_red "CI_RUNNER + flow mapping with write -> red" --contains "has write permissions" \
  -- run_guard "$(make_case flow-write "$(one_job "$V" "    permissions: { contents: read, issues: write }
    steps:
      - run: echo ok
")")"
assert_red "CI_RUNNER + an unreadable permission value (fails closed) -> red" --contains "has write permissions" \
  -- run_guard "$(make_case odd-perm "$(one_job "$V" "    permissions:
      contents: \${{ inputs.level }}
    steps:
      - run: echo ok
")")"
assert_red "CI_RUNNER + workflow read-all, job block with contents: write -> red (the job block wins)" \
  --contains "ci.yml:build: has write permissions but runs on vars.CI_RUNNER" \
  -- run_guard "$(make_case wf-read-job-write "$(one_job "$V" "    permissions:
      contents: write
    steps:
      - run: echo ok
" "permissions: read-all
")")"
assert_red "CI_RUNNER + no permissions block anywhere (repository default) -> red, names the fix" \
  --contains "ci.yml:build: has no \`permissions:\` block at job or workflow level" \
  --contains "add \`permissions: contents: read\` to the job" \
  --contains "no permissions block, counted as write (repository default): ci.yml:build" \
  -- run_guard "$(make_case default-perms "$(one_job "$V" "    steps:
      - run: echo ok
")")"

# ── red: YAML this guard does not read ─────────────────────────────────────────
assert_red "a YAML anchor -> red" --contains "YAML anchor or alias" \
  -- run_guard "$(make_case anchor "$(one_job "$V" "    env: &common
      A: b
$READ")")"
assert_red "a YAML alias -> red" --contains "YAML anchor or alias" \
  -- run_guard "$(make_case alias "$(one_job "$V" "    env: *common
$READ")")"
for key in runs-on permissions uses secrets environment; do
  assert_red "a quoted \`$key\` key -> red" --contains "is quoted or has a space before its colon" \
    -- run_guard "$(make_case "quoted-$key" "$(one_job "$V" "    \"$key\": x
$READ")")"
  assert_red "a \`$key\` key with a space before its colon -> red" --contains "is quoted or has a space before its colon" \
    -- run_guard "$(make_case "spaced-$key" "$(one_job "$V" "    $key : x
$READ")")"
done
# #1842: one case per reader rule that no other case pins.
PERMS='    permissions:
      contents: read
'
assert_red "an anchor right after a \`run: |\` block ends -> red" --contains "YAML anchor or alias" \
  -- run_guard "$(make_case anchor-after-block "$(one_job "$V" "$PERMS    steps:
      - run: |
          echo ok
        env: &e
          A: b
")")"
assert_green "\`run: >\` whose text looks like an alias -> green" --contains "OK: every job" \
  -- run_guard "$(make_case folded-alias-text "$(one_job "$V" "$PERMS    steps:
      - run: >
          *folded text
")")"
assert_red "an anchored sequence item -> red" --contains "YAML anchor or alias" \
  -- run_guard "$(make_case anchored-item "$(one_job "$V" "$PERMS    steps:
      - &step
        run: echo ok
")")"
assert_red "a quoted \`uses\` key on a sequence item -> red" --contains "is quoted or has a space before its colon" \
  -- run_guard "$(make_case quoted-uses-item "$(one_job "$V" "$PERMS    steps:
      - \"uses\": actions/checkout@v4
")")"
assert_red "an anchor inside a flow map -> red" --contains "YAML anchor or alias" \
  -- run_guard "$(make_case flow-map-anchor "$(one_job "$V" "    env: { A: &a b }
$READ")")"
assert_red "an alias inside a flow list -> red" --contains "YAML anchor or alias" \
  -- run_guard "$(make_case flow-list-alias "$(one_job "$V" "    needs: [lint, *dep]
$READ")")"
assert_red "an alias in key position -> red" --contains "YAML anchor or alias" \
  -- run_guard "$(make_case alias-key "$(one_job "$V" "    env:
      *k : v
$READ")")"

# ── red: stale allow-list ──────────────────────────────────────────────────────
case_gone="$(make_case allow-gone "$(one_job "$V" "$READ")")"
rm "$case_gone/.github/workflows/restore-drill.yml"
assert_red "allow-list entry for a job that does not exist -> red" \
  --contains "allow-list entry restore-drill.yml:drill: no such job" -- run_guard "$case_gone"
case_moved="$(make_case allow-moved "$(one_job "$V" "$READ")")"
printf '%s' "${ALLOWED_DEPLOY/runs-on: ubuntu-latest/runs-on: $V}" >"$case_moved/.github/workflows/deploy.yml"
assert_red "allow-listed job already on a runner variable -> red" \
  --contains "allow-list entry deploy.yml:smoke: the job already uses vars.CI_RUNNER" -- run_guard "$case_moved"
case_unpinned="$(make_case allow-unpinned "$(one_job "$V" "$READ")")"
printf 'pins:\n' >"$case_unpinned/scripts/devops/tests/test-check-post-deploy-smoke.sh"
assert_red "allow-listed job whose guard test no longer pins runs-on -> red" \
  --contains "no longer pins the line 'runs-on: ubuntu-latest'" -- run_guard "$case_unpinned"

# ── a scan that reads nothing ──────────────────────────────────────────────────
case_empty="$WS/empty"
guard_test_fake_repo "$case_empty" "$GUARD"
assert_red "no workflow file -> exit 2 (reading nothing is not a pass)" \
  --contains "EXIT=2" --contains "read 0 jobs" -- run_guard_status "$case_empty"
case_unread="$WS/unread"
guard_test_fake_repo "$case_unread" "$GUARD"
printf 'name: CI\non: [push]\njobs:\n  build: { runs-on: ubuntu-latest }\n' >"$case_unread/.github/workflows/ci.yml"
assert_red "no job read -> exit 2, and the structure problems are printed" \
  --contains "EXIT=2" --contains "ci.yml: line 'build: { runs-on: ubuntu-latest }' under \`jobs:\` is not a job" \
  --contains "read 0 jobs" -- run_guard_status "$case_unread"

# ── the real repository ────────────────────────────────────────────────────────
real_jobs() {
  local out n
  out="$(python3 "$SELF_DIR/../$GUARD")" || { printf '%s\n' "$out"; return 1; }
  printf '%s\n' "$out"
  n="$(printf '%s\n' "$out" | sed -n 's/^  Jobs read: *//p')"
  [ "${n:-0}" -gt 0 ] || { echo "FAIL: the guard read ${n:-no} jobs"; return 1; }
}
assert_green "the real repository passes with a non-zero job count" --contains "OK: every job" -- real_jobs

guard_test_summary "test-check-runner-variable.sh"
