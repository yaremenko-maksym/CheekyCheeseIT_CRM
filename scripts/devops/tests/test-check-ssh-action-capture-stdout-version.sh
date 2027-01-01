#!/usr/bin/env bash
# test-check-ssh-action-capture-stdout-version.sh — proves
# scripts/devops/check-ssh-action-capture-stdout-version.py goes RED when a step
# asks appleboy/ssh-action for `capture_stdout` on a version that does not have it.
#
# This guard exists because that exact combination produces NO error at all — the
# step succeeds, `outputs.stdout` is just permanently empty. So the only way to
# know the guard works is to feed it the broken pin and watch it go red; there is
# no runtime symptom to fall back on.
#
# The negative cases include the version-in-a-comment cheat (a "bumped to v1.2.3"
# note above a `uses:` line still pinned at v1.2.0), and the precision cases check
# the guard does NOT fire on a low pin that never asks for capture_stdout — a
# false positive there would push someone to bump a version on a live deploy path
# for no reason, which is its own risk.
set -u
SELF_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$SELF_DIR/lib/harness.sh"

GUARD="check-ssh-action-capture-stdout-version.py"
# The module the guard reads the workflows with.
READER="workflow_yaml.py"

WS="$(guard_test_workspace)"
trap 'rm -rf "$WS"' EXIT

# $1 = case name, $2 = workflow content
make_case() {
  local name="$1" workflow="$2"
  local root="$WS/$name"
  guard_test_fake_repo "$root" "$GUARD" "$READER"
  printf '%s' "$workflow" >"$root/.github/workflows/deploy.yml"
  printf '%s' "$root"
}

run_guard() { python3 "$1/scripts/devops/$GUARD"; }

read -r -d '' SUPPORTED_YML <<'YML' || true
name: Deploy
on: [push]
jobs:
  deploy:
    runs-on: ubuntu-latest
    steps:
      - name: Check backup freshness on VPS (SSH)
        id: backup-check
        uses: appleboy/ssh-action@v1.2.3
        with:
          host: ${{ secrets.VPS_HOST }}
          capture_stdout: true
          script: bash /opt/crm/scripts/devops/check-backup-freshness.sh
YML

read -r -d '' BROKEN_PIN_YML <<'YML' || true
name: Deploy
on: [push]
jobs:
  deploy:
    runs-on: ubuntu-latest
    steps:
      - name: Check backup freshness on VPS (SSH)
        id: backup-check
        uses: appleboy/ssh-action@v1.2.0
        with:
          host: ${{ secrets.VPS_HOST }}
          capture_stdout: true
          script: bash /opt/crm/scripts/devops/check-backup-freshness.sh
YML

# The cheat: prose claims the pin is fine; the pin is not.
read -r -d '' COMMENT_CLAIMS_BUMP_YML <<'YML' || true
name: Deploy
on: [push]
jobs:
  deploy:
    runs-on: ubuntu-latest
    steps:
      # VERSION PIN: bumped to v1.2.1+ because capture_stdout/outputs.stdout
      # only exist from appleboy/ssh-action@v1.2.1 onward. Verified against
      # the v1.2.3 action.yml.
      - name: Check backup freshness on VPS (SSH)
        uses: appleboy/ssh-action@v1.2.0
        with:
          capture_stdout: true
          script: bash /opt/crm/scripts/devops/check-backup-freshness.sh
YML

# No capture_stdout anywhere: an old pin here is deliberate and must stay green
# (bumping every ssh-action step "just in case" is unforced risk on a deploy path).
read -r -d '' OLD_PIN_NO_CAPTURE_YML <<'YML' || true
name: Deploy
on: [push]
jobs:
  deploy:
    runs-on: ubuntu-latest
    steps:
      - name: Restart containers
        uses: appleboy/ssh-action@v1.2.0
        with:
          host: ${{ secrets.VPS_HOST }}
          script: docker compose up -d
YML

# Precision: capture_stdout belongs to the SECOND step. The first step's old pin
# must not inherit it across the step boundary.
read -r -d '' TWO_STEPS_YML <<'YML' || true
name: Deploy
on: [push]
jobs:
  deploy:
    runs-on: ubuntu-latest
    steps:
      - name: Restart containers
        uses: appleboy/ssh-action@v1.2.0
        with:
          script: docker compose up -d
      - name: Check backup freshness on VPS (SSH)
        uses: appleboy/ssh-action@v1.2.3
        with:
          capture_stdout: true
          script: bash /opt/crm/scripts/devops/check-backup-freshness.sh
YML

read -r -d '' ANCIENT_PIN_YML <<'YML' || true
name: Deploy
on: [push]
jobs:
  deploy:
    runs-on: ubuntu-latest
    steps:
      - name: Fetch DDL summary via SSH
        uses: appleboy/ssh-action@v1.1.0
        with:
          capture_stdout: true
          script: cat /opt/crm/summary.txt
YML

echo "== test-check-ssh-action-capture-stdout-version.sh =="
echo

# ── positive ───────────────────────────────────────────────────────────────────
assert_green "capture_stdout on a supported pin (v1.2.3) passes" \
  --contains "Violations found:        0" \
  -- run_guard "$(make_case supported "$SUPPORTED_YML")"

assert_green "old pin WITHOUT capture_stdout is out of scope, stays green" \
  --contains "Violations found:        0" \
  -- run_guard "$(make_case old-pin-no-capture "$OLD_PIN_NO_CAPTURE_YML")"

assert_green "capture_stdout in a LATER step does not incriminate the earlier old pin" \
  --contains "Violations found:        0" \
  -- run_guard "$(make_case two-steps "$TWO_STEPS_YML")"

# ── negative ───────────────────────────────────────────────────────────────────
assert_red "capture_stdout on v1.2.0 (feature does not exist there) -> red" \
  --contains "pinned @v1.2.0" \
  -- run_guard "$(make_case broken-pin "$BROKEN_PIN_YML")"

assert_red "CHEAT: comment claims the pin was bumped, uses: still v1.2.0 -> red" \
  --contains "pinned @v1.2.0" \
  -- run_guard "$(make_case comment-claims-bump "$COMMENT_CLAIMS_BUMP_YML")"

assert_red "capture_stdout on an ancient pin (v1.1.0) -> red" \
  --contains "pinned @v1.1.0" \
  -- run_guard "$(make_case ancient-pin "$ANCIENT_PIN_YML")"

OLD_SHA='7eaf76671a0d7eec5d98ee897acda4f968735a17'
NEW_SHA='91f3272fc5907f4699dcf59761eb622a07342f5a'

assert_red "capture_stdout on a commit SHA of v1.2.0 -> red" \
  --contains "pinned @v1.2.0" \
  -- run_guard "$(make_case sha-old "${BROKEN_PIN_YML/@v1.2.0/@$OLD_SHA # v1.2.0}")"

assert_green "capture_stdout on a commit SHA of v1.2.3 passes" \
  --contains "Violations found:        0" \
  -- run_guard "$(make_case sha-new "${SUPPORTED_YML/@v1.2.3/@$NEW_SHA # v1.2.3}")"

assert_red "a commit SHA without its version -> red, not silently unchecked" \
  --contains "cannot read" \
  -- run_guard "$(make_case sha-bare "${SUPPORTED_YML/@v1.2.3/@$NEW_SHA}")"

assert_red "a quoted uses key is read -> red" \
  --contains "pinned @v1.2.0" \
  -- run_guard "$(make_case quoted-key "${BROKEN_PIN_YML/uses: appleboy\/ssh/\"uses\": appleboy/ssh}")"

assert_red "a quoted capture_stdout value counts as set -> red" \
  --contains "pinned @v1.2.0" \
  -- run_guard "$(make_case quoted-true "${BROKEN_PIN_YML/capture_stdout: true/capture_stdout: 'true'}")"

assert_red "an expression can turn out true, so it counts as set -> red" \
  --contains "pinned @v1.2.0" \
  -- run_guard "$(make_case expression "${BROKEN_PIN_YML/capture_stdout: true/capture_stdout: \$\{\{ inputs.capture \}\}}")"

assert_green "capture_stdout: false is not a use of it" \
  --contains "Violations found:        0" \
  -- run_guard "$(make_case set-false "${BROKEN_PIN_YML/capture_stdout: true/capture_stdout: false}")"

# ── S9: every way to write the step is read ────────────────────────────────────
STEPS='name: Deploy
on: [push]
jobs:
  deploy:
    runs-on: ubuntu-latest
    steps:
'
assert_red "with: above uses: is read -> red" \
  --contains "ssh-action steps read:   1" --contains "pinned @v1.2.0" \
  -- run_guard "$(make_case with-above "$STEPS      - name: a
        with:
          capture_stdout: true
          script: ls
        uses: appleboy/ssh-action@v1.2.0
")"

assert_red "a step that starts with uses: is read -> red" \
  --contains "pinned @v1.2.0" \
  -- run_guard "$(make_case dash-old "$STEPS      - uses: appleboy/ssh-action@v1.2.0
        with: { capture_stdout: true, script: ls }
")"

assert_green "a step that starts with uses: on a supported pin passes" \
  --contains "ssh-action steps read:   1" --contains "Violations found:        0" \
  -- run_guard "$(make_case dash-new "$STEPS      - uses: appleboy/ssh-action@v1.2.3
        with: { capture_stdout: true, script: ls }
")"

action_root="$(make_case local-action "$SUPPORTED_YML")"
mkdir -p "$action_root/.github/actions/read"
printf '%s' "name: read
runs:
  using: composite
  steps:
    - uses: appleboy/ssh-action@v1.2.0
      with: { capture_stdout: true, script: ls }
" >"$action_root/.github/actions/read/action.yml"
assert_red "a step in .github/actions is read -> red" \
  --contains "read/action.yml:5" --contains "pinned @v1.2.0" \
  -- run_guard "$action_root"

assert_green "a name and a script comment that only mention the action are not a step" \
  --contains "ssh-action steps read:   1" \
  -- run_guard "$(make_case mention "$SUPPORTED_YML
      - name: Restart (was appleboy/ssh-action)
        run: |
          # see appleboy/ssh-action@v1.2.0
          ls
")"

assert_red "no ssh-action step at all -> red, not a pass on nothing" \
  --contains "read 0 appleboy/ssh-action steps in 1 files" \
  -- run_guard "$(make_case no-steps "$STEPS      - run: ls
")"

assert_red "the image instead of the action -> red, not silently unread" \
  --contains "cannot read" \
  -- run_guard "$(make_case docker-run "$SUPPORTED_YML
      - run: docker run --rm appleboy/drone-ssh:1.8.1
")"

guard_test_summary "test-check-ssh-action-capture-stdout-version.sh"
