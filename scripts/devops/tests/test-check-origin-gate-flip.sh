#!/usr/bin/env bash
# test-check-origin-gate-flip.sh — proves scripts/devops/check-origin-gate-flip.py goes RED
# when ORIGIN_GATE_MODE flips to `enforce` and the Cloudflare range freshness check is not
# clean, stays GREEN when nothing flips (without running the check at all), and refuses
# (exit 2, "could not look") when it cannot read the value it guards.
#
# Fixture: a throwaway git repo per case (base commit, head commit). The freshness check is
# replaced through ORIGIN_GATE_FRESHNESS_CMD by a stub that records it ran and exits with
# FAKE_RC, so the "did it run" question is answered by a marker file, not by belief.
set -u
SELF_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$SELF_DIR/lib/harness.sh"

GUARD="$GUARD_DIR/check-origin-gate-flip.py"
WS="$(guard_test_workspace)"
trap 'rm -rf "$WS"' EXIT

STUB="$WS/stub-freshness.sh"
cat >"$STUB" <<'EOF'
#!/usr/bin/env bash
echo "stub freshness check ran" >>"$STUB_MARKER"
echo "stub: drift detected (FAKE_RC=${FAKE_RC:-0})"
exit "${FAKE_RC:-0}"
EOF
chmod +x "$STUB"
export ORIGIN_GATE_FRESHNESS_CMD="bash $STUB"

deploy_yml() { # $1 = env value line ("" = no entry); $2 = extra jobs YAML (optional)
  printf 'name: Deploy\non:\n  push:\nenv:\n  CRM_CSP_MODE: enforcing\n'
  printf '  # ORIGIN_GATE_MODE: enforce   (a comment must not count)\n'
  [ -n "$1" ] && printf '  %s\n' "$1"
  printf 'jobs:\n  build:\n    steps:\n      - run: echo ORIGIN_GATE_MODE=enforce\n'
  [ -n "${2:-}" ] && printf '%s\n' "$2"
  return 0
}
dockerfile() { # $1 = ARG default ("" = no ARG line)
  printf 'FROM nginx\n# ARG ORIGIN_GATE_MODE=enforce in a comment does not count\n'
  [ -n "$1" ] && printf 'ARG ORIGIN_GATE_MODE=%s\n' "$1"
  printf 'RUN true\n'
}

# make_repo <name> <base env line> <base arg> <head env line> <head arg> [<base jobs> <head jobs>]
make_repo() {
  local r="$WS/$1"
  mkdir -p "$r/.github/workflows" "$r/nginx"
  (
    cd "$r" || exit 2
    git init -q -b main
    git config user.email test@example.invalid
    git config user.name test
    git config commit.gpgsign false
    deploy_yml "$2" "${6:-}" >.github/workflows/deploy.yml
    dockerfile "$3" >nginx/Dockerfile
    git add -A && git commit -q -m base && git tag base
    deploy_yml "$4" "${7:-}" >.github/workflows/deploy.yml
    dockerfile "$5" >nginx/Dockerfile
    git add -A && git commit -q --allow-empty -m head
  ) || { echo "FATAL: fixture $1"; exit 2; }
  printf '%s' "$r"
}

guard() { # $1 = repo; rest = extra args. Marker reset per call.
  local r="$1"
  shift
  rm -f "$WS/marker"
  STUB_MARKER="$WS/marker" python3 "$GUARD" --root "$r" "$@"
}
export -f guard 2>/dev/null || true
export GUARD WS

ran_stub() { [ -f "$WS/marker" ]; }

R="$(make_repo same 'ORIGIN_GATE_MODE: observe' observe 'ORIGIN_GATE_MODE: observe' observe)"
assert_green "no change -> 0, freshness check not run" \
  --contains "no flip to enforce" --not-contains "stub: drift" \
  -- guard "$R" --base base

R="$(make_repo flip_ok 'ORIGIN_GATE_MODE: observe' observe 'ORIGIN_GATE_MODE: enforce' observe)"
assert_green "observe->enforce in deploy.yml, freshness clean -> 0" \
  --contains "flip to enforce detected in: .github/workflows/deploy.yml" \
  --contains "flip to enforce: Cloudflare range check clean" \
  -- env FAKE_RC=0 bash -c 'guard "$0" --base base' "$R"

assert_red "observe->enforce in deploy.yml, freshness drifted -> 1" \
  --contains "FAIL: ORIGIN_GATE_MODE flips to enforce" --contains "exited 1" \
  --contains "origin-gate-rollout-runbook.md" --not-contains "could not look" \
  -- env FAKE_RC=1 bash -c 'guard "$0" --base base' "$R"

R="$(make_repo flip_quoted 'ORIGIN_GATE_MODE: observe' observe "ORIGIN_GATE_MODE: 'enforce'  # flip" observe)"
assert_red "quoted 'enforce' with a trailing comment still counts as a flip" \
  --contains "flip to enforce detected" --contains "FAIL:" \
  -- env FAKE_RC=1 bash -c 'guard "$0" --base base' "$R"

R="$(make_repo flip_docker 'ORIGIN_GATE_MODE: observe' observe 'ORIGIN_GATE_MODE: observe' enforce)"
assert_red "flip in nginx/Dockerfile only -> runs the freshness check" \
  --contains "flip to enforce detected in: nginx/Dockerfile" --contains "stub: drift detected" \
  -- env FAKE_RC=1 bash -c 'guard "$0" --base base' "$R"

R="$(make_repo unflip 'ORIGIN_GATE_MODE: enforce' enforce 'ORIGIN_GATE_MODE: observe' observe)"
assert_green "enforce->observe -> 0 without running the (failing) freshness check" \
  --contains "no flip to enforce" --not-contains "stub: drift" \
  -- env FAKE_RC=1 bash -c 'guard "$0" --base base' "$R"
if ran_stub; then
  echo "  FAIL  enforce->observe ran the freshness stub (marker present)"
  GUARD_TEST_FAIL=$((GUARD_TEST_FAIL + 1))
fi

R="$(make_repo already 'ORIGIN_GATE_MODE: enforce' enforce 'ORIGIN_GATE_MODE: enforce' enforce)"
assert_green "enforce at base and head is not a flip -> 0" \
  --contains "no flip to enforce" -- env FAKE_RC=1 bash -c 'guard "$0" --base base' "$R"

R="$(make_repo missing_head 'ORIGIN_GATE_MODE: observe' observe '' observe)"
assert_red "value missing at HEAD (wiring moved) -> 2, not a pass" \
  --contains "could not look" --contains "ORIGIN_GATE_MODE not found in .github/workflows/deploy.yml" \
  -- guard "$R" --base base

R="$(make_repo missing_arg 'ORIGIN_GATE_MODE: observe' observe 'ORIGIN_GATE_MODE: observe' '')"
assert_red "Dockerfile ARG missing at HEAD -> 2" \
  --contains "could not look" --contains "nginx/Dockerfile" -- guard "$R" --base base

R="$(make_repo expr 'ORIGIN_GATE_MODE: observe' observe 'ORIGIN_GATE_MODE: ${{ vars.GATE }}' observe)"
assert_red "HEAD value neither observe nor enforce (an expression) -> 2" \
  --contains "could not look" --contains "neither observe nor enforce" -- guard "$R" --base base

# ── CR-M-2: enforce set somewhere other than the top-level env ───────────────────
OBS='ORIGIN_GATE_MODE: observe'
PASS_JOB='  nginx:
    env:
      ORIGIN_GATE_MODE: ${{ env.ORIGIN_GATE_MODE }}
    steps:
      - uses: docker/build-push-action@v6
        with:
          build-args: |
            # ORIGIN_GATE_MODE=enforce in a comment does not count
            ORIGIN_GATE_MODE=${{ env.ORIGIN_GATE_MODE }}'
JOB_ENF='  nginx:
    env:
      ORIGIN_GATE_MODE: enforce
    steps:
      - uses: docker/build-push-action@v6
        with:
          build-args: |
            ORIGIN_GATE_MODE=${{ env.ORIGIN_GATE_MODE }}'
STEP_ENF='  nginx:
    steps:
      - uses: docker/build-push-action@v6
        env:
          ORIGIN_GATE_MODE: "enforce"
        with:
          build-args: ORIGIN_GATE_MODE=${{ env.ORIGIN_GATE_MODE }}'
BA_ENF='  nginx:
    steps:
      - uses: docker/build-push-action@v6
        with:
          build-args: |
            VITE_API_URL=/api
            ORIGIN_GATE_MODE=enforce'
CLI_ENF='  nginx:
    steps:
      - run: |
          docker buildx build \
            --build-arg ORIGIN_GATE_MODE=enforce -t x .'
EXPR_BA='  nginx:
    env:
      OTHER: enforce
    steps:
      - uses: docker/build-push-action@v6
        with:
          build-args: |
            ORIGIN_GATE_MODE=${{ env.OTHER }}'
EXPR_JOB='  nginx:
    env:
      ORIGIN_GATE_MODE: ${{ vars.GATE }}
    steps:
      - run: true'

R="$(make_repo job_enf "$OBS" observe "$OBS" observe "$PASS_JOB" "$JOB_ENF")"
assert_red "job-level env enforce overriding top-level observe is a flip; drifted check -> 1" \
  --contains "flip to enforce detected in: .github/workflows/deploy.yml (job/step-level env)" \
  --contains "job/step-level env enforce: base=0 head=1" --contains "stub: drift detected" \
  --contains "FAIL:" -- env FAKE_RC=1 bash -c 'guard "$0" --base base' "$R"

R="$(make_repo step_enf "$OBS" observe "$OBS" observe "$PASS_JOB" "$STEP_ENF")"
assert_green "step-level env \"enforce\" is a flip; clean check -> 0" \
  --contains "flip to enforce detected in: .github/workflows/deploy.yml (job/step-level env)" \
  --contains "flip to enforce: Cloudflare range check clean" \
  -- env FAKE_RC=0 bash -c 'guard "$0" --base base' "$R"

R="$(make_repo ba_enf "$OBS" observe "$OBS" observe "$PASS_JOB" "$BA_ENF")"
assert_red "literal ORIGIN_GATE_MODE=enforce in a build-args block is a flip -> 1" \
  --contains "flip to enforce detected in: .github/workflows/deploy.yml (build-args literal)" \
  --contains "FAIL:" -- env FAKE_RC=1 bash -c 'guard "$0" --base base' "$R"

R="$(make_repo cli_enf "$OBS" observe "$OBS" observe "$PASS_JOB" "$CLI_ENF")"
assert_red "literal --build-arg ORIGIN_GATE_MODE=enforce in a run: block is a flip -> 1" \
  --contains "flip to enforce detected in: .github/workflows/deploy.yml (--build-arg literal)" \
  --contains "FAIL:" -- env FAKE_RC=1 bash -c 'guard "$0" --base base' "$R"

R="$(make_repo pass_same "$OBS" observe "$OBS" observe "$PASS_JOB" "$PASS_JOB")"
assert_green "nested \${{ env.ORIGIN_GATE_MODE }} pass-through and commented literal -> no flip" \
  --contains "no flip to enforce" --not-contains "stub: drift" \
  -- env FAKE_RC=1 bash -c 'guard "$0" --base base' "$R"
if ran_stub; then
  echo "  FAIL  pass-through ran the freshness stub (marker present)"
  GUARD_TEST_FAIL=$((GUARD_TEST_FAIL + 1))
fi

R="$(make_repo job_same "$OBS" observe "$OBS" observe "$JOB_ENF" "$JOB_ENF")"
assert_green "job-level enforce already at base is not a flip -> 0" \
  --contains "no flip to enforce" -- env FAKE_RC=1 bash -c 'guard "$0" --base base' "$R"

R="$(make_repo expr_ba "$OBS" observe "$OBS" observe "$PASS_JOB" "$EXPR_BA")"
assert_red "build-arg ORIGIN_GATE_MODE=\${{ env.OTHER }} (not the pass-through) -> 2" \
  --contains "could not look" --contains "a build-arg ORIGIN_GATE_MODE" \
  -- guard "$R" --base base

R="$(make_repo cli_pass "$OBS" observe "$OBS" observe "$PASS_JOB" '  nginx:
    steps:
      - run: docker build --build-arg ORIGIN_GATE_MODE="$ORIGIN_GATE_MODE" --build-arg ORIGIN_GATE_MODE=observe .')"
assert_green "shell pass-through and observe in --build-arg are neutral -> 0" \
  --contains "no flip to enforce" -- env FAKE_RC=1 bash -c 'guard "$0" --base base' "$R"

R="$(make_repo expr_job "$OBS" observe "$OBS" observe "$PASS_JOB" "$EXPR_JOB")"
assert_red "nested env value that is an expression -> 2" \
  --contains "could not look" --contains "neither observe, enforce nor" \
  -- guard "$R" --base base

R="$WS/same"
assert_red "bad base ref -> 2" \
  --contains "could not look" --contains "does not resolve" -- guard "$R" --base no-such-ref
assert_red "no base at all (no --base, no BASE_SHA) -> 2" \
  --contains "could not look" --contains "no base ref" -- env BASE_SHA= bash -c 'guard "$0"' "$R"
assert_green "BASE_SHA env is honoured" \
  --contains "no flip to enforce" -- env BASE_SHA=base bash -c 'guard "$0"' "$R"

# Exact exit codes (assert_red only proves non-zero; 1 and 2 mean different things).
R="$WS/flip_ok"
FAKE_RC=1 guard "$R" --base base >/dev/null
rc=$?
R2="$WS/same"
guard "$R2" --base no-such-ref >/dev/null
rc2=$?
assert_green "exit codes are exactly 1 (violation) and 2 (could not look)" \
  -- test "$rc:$rc2" = "1:2"

assert_red "a freshness command that is not on PATH is named" \
  --contains "could not look" --contains "is not on PATH" \
  -- env ORIGIN_GATE_FRESHNESS_CMD=no-such-shell-for-this-case bash -c 'guard "$0" --base base' "$WS/flip_ok"

# The stub is named fresh.cmd because Windows runs a file by its extension; Linux runs it by the shebang and chmod.
printf '#!/bin/sh\nexit 0\n' >"$WS/flip_ok/fresh.cmd"
chmod +x "$WS/flip_ok/fresh.cmd"
assert_green "a relative freshness command is looked up under --root" --contains "range check clean" \
  -- env ORIGIN_GATE_FRESHNESS_CMD=./fresh.cmd bash -c 'guard "$0" --base base' "$WS/flip_ok"

printf 'printf "\\255\\n"\n' >"$WS/garbled.sh"
assert_green "output that does not decode keeps the check's verdict" --contains "range check clean" \
  -- env ORIGIN_GATE_FRESHNESS_CMD="bash $WS/garbled.sh" bash -c 'guard "$0" --base base' "$WS/flip_ok"

guard_test_summary "test-check-origin-gate-flip"
