#!/usr/bin/env bash
# test-check-ssh-action-script-size.sh — proves
# scripts/devops/check-ssh-action-script-size.py goes RED when an appleboy/ssh-action
# step's inline `script:` approaches Linux MAX_ARG_STRLEN.
#
# This guard exists because the real failure has no gradient and no early symptom.
# On 2026-10-19 deploy.yml's main SSH step crossed 131072 bytes and the deploy of
# b2054f8a1 died with "Argument list too long" before the step started — every guard
# green, prettier clean, YAML valid, and `main` undeployable for every commit until
# the step was restructured. So the only way to know this guard works is to hand it
# an oversized script and watch it refuse.
#
# The negative cases include the comment cheat (prose claiming the script "was moved
# to script_path" above a block that was not), and the precision cases check the two
# false positives that would do real damage: a `script:` belonging to some OTHER
# action must never be charged to an ssh-action step, and a short dispatch to a file
# already on the VPS must stay green — that being the escape hatch the guard's own
# error message tells people to take.
#
# One case asserts an EXACT byte count. The incident was first mis-measured by
# hand-counting source lines (reported 131538/+466 when the real figure was
# 133905/+2833), and a size guard whose arithmetic nobody checks is decoration —
# so the number itself is under test, not just the verdict.
set -u
SELF_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$SELF_DIR/lib/harness.sh"

GUARD="check-ssh-action-script-size.py"
# The module the guard reads the workflows with.
READER="workflow_yaml.py"

WS="$(guard_test_workspace)"
trap 'rm -rf "$WS"' EXIT

# $1 = case name, $2 = workflow content, $3 = bytes of script file to generate
#      ("absent" to omit the file entirely)
make_path_case() {
  local name="$1" workflow="$2" bytes="$3"
  local root="$WS/$name"
  guard_test_fake_repo "$root" "$GUARD" "$READER"
  mkdir -p "$root/scripts/devops"
  printf '%s' "$workflow" >"$root/.github/workflows/deploy.yml"
  if [ "$bytes" != "absent" ]; then
    awk -v n="$bytes" 'BEGIN { for (i = 0; i < n; i++) printf "x" }' \
      >"$root/scripts/devops/deploy-stack-on-vps.sh"
  fi
  printf '%s' "$root"
}

# $1 = case name, $2 = workflow content
make_case() {
  local name="$1" workflow="$2"
  local root="$WS/$name"
  guard_test_fake_repo "$root" "$GUARD" "$READER"
  printf '%s\n' "$workflow" >"$root/.github/workflows/deploy.yml"
  printf '%s' "$root"
}

# $1 = case name, $2 = `uses:` value, $3 = extra `with:` lines (may be empty),
# $4 = how many body lines of inline script to generate.
# Builds a workflow whose step carries a deliberately huge inline `script:`.
make_big_case() {
  local name="$1" uses="$2" extra="$3" count="$4"
  local root="$WS/$name"
  guard_test_fake_repo "$root" "$GUARD" "$READER"
  local wf="$root/.github/workflows/deploy.yml"
  {
    echo "name: Deploy"
    echo "on: [push]"
    echo "jobs:"
    echo "  deploy:"
    echo "    runs-on: ubuntu-latest"
    echo "    steps:"
    echo "      - name: Pull, up, migrate, health-check via SSH"
    echo "        uses: $uses"
    echo "        with:"
    echo "          host: \${{ secrets.VPS_HOST }}"
    [ -n "$extra" ] && printf '%s\n' "$extra"
    echo "          script: |"
    echo "            set -euo pipefail"
    # ~50 bytes per line once dedented, so 2600 lines lands well past 100000.
    awk -v n="$count" 'BEGIN { for (i = 0; i < n; i++) printf "            echo \"==> applying DDL block %05d of the deploy\"\n", i }'
  } >"$wf"
  printf '%s' "$root"
}

run_guard() { python3 "$1/scripts/devops/$GUARD"; }

read -r -d '' SMALL_YML <<'YML' || true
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
          script: |
            echo aaa
            echo aaa
            echo aaa
YML

# The post-fix shape of the real step: no inline script at all.
read -r -d '' SCRIPT_PATH_YML <<'YML' || true
name: Deploy
on: [push]
jobs:
  deploy:
    runs-on: ubuntu-latest
    steps:
      - name: Checkout (for the deploy script passed via script_path)
        uses: actions/checkout@v4
      - name: Pull, up, migrate, health-check via SSH
        uses: appleboy/ssh-action@v1.2.0
        with:
          host: ${{ secrets.VPS_HOST }}
          envs: IMAGE_TAG,GH_ACTOR,GHCR_TOKEN,CRM_CSP_MODE
          script_path: ${{ github.workspace }}/scripts/devops/deploy-stack-on-vps.sh
YML

# The post-both-incidents real shape: body delivered by scp, command is a path.
read -r -d '' DISPATCH_YML <<'YML' || true
name: Deploy
on: [push]
jobs:
  deploy:
    runs-on: ubuntu-latest
    steps:
      - name: Copy the deploy script to the VPS via SCP
        uses: appleboy/scp-action@v0.1.7
        with:
          source: 'scripts/devops/deploy-stack-on-vps.sh'
          target: '/opt/crm'
      - name: Pull, up, migrate, health-check via SSH
        uses: appleboy/ssh-action@v1.2.0
        with:
          host: ${{ secrets.VPS_HOST }}
          envs: IMAGE_TAG,GH_ACTOR,GHCR_TOKEN,CRM_CSP_MODE
          script: bash /opt/crm/scripts/devops/deploy-stack-on-vps.sh
YML

# Precision: a small ssh-action step FOLLOWED by a different action carrying a big
# `script:`. The second step's payload must not be attributed to the first.
read -r -d '' NEIGHBOUR_YML <<'YML' || true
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
      - name: Some other action that also happens to take a script
        uses: not-appleboy/other-action@v3
        with:
          script: |
            # a very long body that belongs to a DIFFERENT action and is therefore
            # irrelevant to MAX_ARG_STRLEN on INPUT_SCRIPT
            echo "padding padding padding padding padding padding padding padding"
            echo "padding padding padding padding padding padding padding padding"
YML

# An explicit block indentation indicator: two of the four spaces belong to the value.
read -r -d '' INDICATOR_YML <<'YML' || true
name: Deploy
on: [push]
jobs:
  deploy:
    runs-on: ubuntu-latest
    steps:
      - name: Restart containers
        uses: appleboy/ssh-action@v1.2.0
        with:
          script: |2
              echo aaa
YML

echo "== test-check-ssh-action-script-size.sh =="
echo

# ── positive ───────────────────────────────────────────────────────────────────
assert_green "a small inline script passes" \
  --contains "Violations found:              0" \
  -- run_guard "$(make_case small "$SMALL_YML")"

# Exact arithmetic: three 8-byte lines, each newline-terminated = 27 bytes.
assert_green "the reported byte count is exact (3 x \"echo aaa\\n\" = 27 bytes)" \
  --contains "27B /     3 lines" \
  -- run_guard "$(make_case exact-bytes "$SMALL_YML")"

# ── script_path is MEASURED, not exempt ────────────────────────────────────────
# The first version of this guard treated script_path: as out of scope, because
# it looked like an escape from INPUT_SCRIPT. It is not: drone-ssh os.ReadFiles
# the file into the same command string it sends to ssh.Stream, so the body still
# crosses as one SSH exec argument and the REMOTE /bin/bash refuses it. The deploy
# of 3928ba00e failed that way while this guard printed "Violations found: 0".
# These two cases are the ones that would have caught it.
assert_red "a big file behind script_path: -> red (it still ships as a command string)" \
  --contains "via script_path:" \
  --contains "over budget by" \
  -- run_guard "$(make_path_case sp-big "$SCRIPT_PATH_YML" 120000)"

assert_green "a small file behind script_path: -> green, and measured (not skipped)" \
  --contains "ssh-action command payloads:   1" \
  --contains "(script_path:)" \
  -- run_guard "$(make_path_case sp-small "$SCRIPT_PATH_YML" 500)"

assert_red "script_path: pointing at a missing file -> red, not silently unmeasured" \
  --contains "does not exist" \
  -- run_guard "$(make_path_case sp-missing "$SCRIPT_PATH_YML" absent)"

# The shape that actually works: the body travels by scp, the command is a path.
assert_green "a short dispatch to a file already on the VPS is the escape hatch -> green" \
  --contains "Violations found:              0" \
  -- run_guard "$(make_case dispatch "$DISPATCH_YML")"

assert_green "a big script: on a NON-ssh-action step is out of scope" \
  --contains "Violations found:              0" \
  -- run_guard "$(make_case neighbour "$NEIGHBOUR_YML")"

other_root="$(make_big_case big-other-action 'not-appleboy/other-action@v3' '' 2600)"
printf '%s' "$SMALL_YML" >"$other_root/.github/workflows/small.yml"
assert_green "a big script: on a non-ssh-action step is not charged to an ssh-action step" \
  --contains "ssh-action steps read:         1" --contains "Violations found:              0" \
  -- run_guard "$other_root"

# ── negative ───────────────────────────────────────────────────────────────────
assert_red "the incident: an inline script past the budget -> red" \
  --contains "over budget by" \
  --contains "Argument list too long" \
  --contains "script_path" \
  -- run_guard "$(make_big_case oversized 'appleboy/ssh-action@v1.2.0' '' 2600)"

assert_red "a step pinned to a commit SHA is measured like a tag -> red" \
  --contains "over budget by" \
  -- run_guard "$(make_big_case sha-pin \
    'appleboy/ssh-action@7eaf76671a0d7eec5d98ee897acda4f968735a17 # v1.2.0' '' 2600)"

assert_red "a quoted uses: value is read and measured -> red" \
  --contains "over budget by" \
  -- run_guard "$(make_big_case quoted-uses '"appleboy/ssh-action@v1.2.0"' '' 2600)"

assert_red "an action named on the line below uses: is read and measured -> red" \
  --contains "over budget by" \
  -- run_guard "$(make_big_case folded-uses $'>-\n          appleboy/ssh-action@v1.2.0' '' 2600)"

assert_red "CHEAT: a comment claims the script moved to script_path, the block is still inline -> red" \
  --contains "over budget by" \
  -- run_guard "$(make_big_case comment-claims-moved 'appleboy/ssh-action@v1.2.0' \
    '          # Moved to script_path (scripts/devops/deploy-stack-on-vps.sh) so this
          # step is no longer bounded by MAX_ARG_STRLEN. Verified under 100000 bytes.' 2600)"

assert_green "a block indentation indicator is honoured in the byte count (2 more spaces = 11 bytes)" \
  --contains "11B /     1 lines" \
  -- run_guard "$(make_case indicator "$INDICATOR_YML")"

# ── S9: every way to write the step is read ────────────────────────────────────
STEPS='name: Deploy
on: [push]
jobs:
  deploy:
    runs-on: ubuntu-latest
    steps:
'
# ~60 bytes a line, deeper than any key below.
BIG_BODY="$(awk 'BEGIN { for (i = 0; i < 2000; i++) printf "              echo \"==> applying DDL block %05d of the deploy, padded\"\n", i }')"

assert_red "with: above uses: is measured -> red" \
  --contains "ssh-action steps read:         1" --contains "over budget by" \
  -- run_guard "$(make_case with-above "$STEPS      - name: a
        with:
          script: |
$BIG_BODY
        uses: appleboy/ssh-action@v1.2.0
")"

assert_red "a step that starts with uses: is measured -> red" \
  --contains "over budget by" \
  -- run_guard "$(make_case dash-big "$STEPS      - uses: appleboy/ssh-action@v1.2.0
        with:
          script: |
$BIG_BODY
")"

assert_green "a small step that starts with uses: passes" \
  --contains "ssh-action steps read:         1" --contains "Violations found:              0" \
  -- run_guard "$(make_case dash-small "$STEPS      - uses: appleboy/ssh-action@v1.2.0
        with: { script: ls }
")"

action_root="$(make_case local-action "$SMALL_YML")"
mkdir -p "$action_root/.github/actions/ship"
printf '%s' "name: ship
runs:
  using: composite
  steps:
    - uses: appleboy/ssh-action@v1.2.0
      with:
        script: |
$BIG_BODY
" >"$action_root/.github/actions/ship/action.yml"
assert_red "a step in .github/actions is measured -> red" \
  --contains "ship/action.yml" --contains "over budget by" \
  -- run_guard "$action_root"

assert_green "a name and a script comment that only mention the action are not a step" \
  --contains "ssh-action steps read:         1" \
  -- run_guard "$(make_case mention "$STEPS      - name: Restart (was appleboy/ssh-action@v1.0.0)
        run: |
          # see appleboy/ssh-action
          ls
      - uses: appleboy/ssh-action@v1.2.0
        with: { script: ls }
")"

# Half of the budget inline and half in the file: together one string over the budget.
assert_red "script: and script_path: in one step are added up -> red" \
  --contains "via script + script_path:" --contains "over budget by" \
  -- run_guard "$(make_path_case both "${SCRIPT_PATH_YML}
          script: |
$(head -n 1000 <<<"$BIG_BODY")
" 60000)"

assert_red "a script that runs the image itself -> red, not silently unmeasured" \
  --contains "cannot read" \
  -- run_guard "$(make_case docker-run "$STEPS      - run: docker run --rm appleboy/drone-ssh:1.8.1
")"

assert_red "no ssh-action step at all -> red, not a pass on nothing" \
  --contains "read 0 appleboy/ssh-action steps in 1 files" \
  -- run_guard "$(make_case no-steps "$STEPS      - run: ls
")"

assert_red "the action under another spelling of its path -> red" \
  --contains "cannot read" \
  -- run_guard "$(make_case dot-path "$STEPS      - uses: appleboy/ssh-action/.@v1.2.0
        with: { script: ls }
")"

assert_red "a script: that comes from a step output -> red, its length is unknown" \
  --contains "whose length is known only when it runs" \
  -- run_guard "$(make_case open-expression "$STEPS      - uses: appleboy/ssh-action@v1.2.0
        with:
          script: \${{ steps.b.outputs.script }}
")"

assert_green "a script: with a secret or a sha in it is measured" \
  --contains "ssh-action command payloads:   1" \
  -- run_guard "$(make_case bounded-expression "$STEPS      - uses: appleboy/ssh-action@v1.2.0
        with:
          script: run \${{ secrets.NAME }} \${{ github.sha }}
")"

assert_red "a script: with the body of a pull request in it -> red, its length is unknown" \
  --contains "whose length is known only when it runs" \
  -- run_guard "$(make_case long-expression "$STEPS      - uses: appleboy/ssh-action@v1.2.0
        with:
          script: \${{ github.event.pull_request.body }}
")"

assert_red "a secret and a variable count with the most GitHub stores in one -> red, shown apart" \
  --contains "B + 98304B for stored values" --contains "counts as 49152 bytes" \
  --contains "Largest payload:               2436B + 98304B" --contains "over budget by 753 bytes" \
  -- run_guard "$(make_case stored-values "$STEPS      - uses: appleboy/ssh-action@v1.2.0
        with:
          script: |
            echo \${{ secrets.A }} \${{ vars.B }}
$(head -n 40 <<<"$BIG_BODY")
      - uses: appleboy/ssh-action@v1.2.0
        with:
          script: |
$(head -n 80 <<<"$BIG_BODY")
")"

assert_green "the whole secrets or vars object in a script is one word, not a stored value" \
  --contains "74B /     2 lines" --not-contains "stored values" \
  -- run_guard "$(make_case stored-objects "$STEPS      - uses: appleboy/ssh-action@v1.2.0
        with:
          script: |
            # no \${{ secrets.* }} and no \${{ vars.* }} here, a value goes via env:
            ls
")"

assert_green "a token, a sha or a ref of github is short, not a stored value" \
  --contains "61B /     1 lines" --not-contains "stored values" \
  -- run_guard "$(make_case github-values "$STEPS      - uses: appleboy/ssh-action@v1.2.0
        with:
          script: |
            echo \${{ github.token }} \${{ github.sha }} \${{ github.ref }}
")"

assert_red "a with: that is not a map -> red" \
  --contains "cannot read" \
  -- run_guard "$(make_case with-list "$STEPS      - uses: appleboy/ssh-action@v1.2.0
        with: [script, ls]
")"

assert_red "an input name in another case is the same input -> red" \
  --contains "over budget by" \
  -- run_guard "$(make_case input-case "$STEPS      - uses: appleboy/ssh-action@v1.2.0
        with:
          SCRIPT: |
$BIG_BODY
")"

assert_red "a file that is not YAML -> red" \
  --contains "is not YAML" \
  -- run_guard "$(make_case broken-yaml "$STEPS      - uses: 'appleboy/ssh-action@v1.2.0
")"

no_yaml_root="$(make_case no-pyyaml "$SMALL_YML")"
echo 'raise ImportError("not installed")' >"$no_yaml_root/scripts/devops/yaml.py"
assert_red "a Python without PyYAML -> red, not a pass" \
  --contains "PyYAML is missing" \
  -- run_guard "$no_yaml_root"

guard_test_summary "test-check-ssh-action-script-size.sh"
