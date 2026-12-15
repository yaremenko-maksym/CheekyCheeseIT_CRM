#!/usr/bin/env bash
# test-check-build-arg-secrets.sh — proves scripts/devops/check-build-arg-secrets.py goes RED
# when a NEW `${{ secrets.X }}` appears in a docker `build-args:` block (or a listed entry
# goes stale, or an entry has no reason), stays GREEN on the listed set, and refuses
# (exit 2, "could not look") when it can no longer see what it guards.
#
# Fixtures are plain directories passed with --root; the real repo case runs last.
set -u
SELF_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$SELF_DIR/lib/harness.sh"

GUARD="$GUARD_DIR/check-build-arg-secrets.py"
WS="$(guard_test_workspace)"
trap 'rm -rf "$WS"' EXIT

# deploy.yml with one build-args block. $1 = extra build-args lines (already indented).
deploy() {
  cat <<'EOF'
name: Deploy
jobs:
  build:
    # build-args: in a comment must not count as a block
    steps:
      - uses: docker/build-push-action@v6
        with:
          file: nginx/Dockerfile
          build-args: |
            VITE_API_URL=/api
            SITE_KEY=${{ secrets.SITE_KEY }}
EOF
  [ -n "$1" ] && printf '%s\n' "$1"
  cat <<'EOF'
          tags: |
            ghcr.io/x/y:main
      - run: echo "${{ secrets.NOT_A_BUILD_ARG }}"
EOF
}

# make_case <name> <extra build-args lines> <allow-list body>
make_case() {
  local r="$WS/$1"
  mkdir -p "$r/.github/workflows" "$r/scripts/devops"
  deploy "$2" >"$r/.github/workflows/deploy.yml"
  printf '%s\n' "$3" >"$r/scripts/devops/build-arg-secrets.allowlist"
  printf '%s' "$r"
}

LIST='# header comment

SITE_KEY  # Turnstile site key: public by design'

R="$(make_case listed '' "$LIST")"
assert_green "only listed secrets -> 0 (run: secrets outside build-args ignored)" \
  --contains "secret substitutions: 1" --contains "OK:" --not-contains "NOT_A_BUILD_ARG" \
  -- python3 "$GUARD" --root "$R"

R="$(make_case new '            FOO=${{ secrets.FOO }}' "$LIST")"
assert_red "new secret in build-args -> 1" \
  --contains ".github/workflows/deploy.yml:12: build-arg substitutes secrets.FOO" \
  --contains "runtime env" --not-contains "could not look" \
  -- python3 "$GUARD" --root "$R"

R="$(make_case spacing '            BAR=${{secrets.BAR}}' "$LIST")"
assert_red "spacing variant \${{secrets.X}} is detected" \
  --contains "secrets.BAR, which is not in the allow-list" -- python3 "$GUARD" --root "$R"

R="$(make_case spacing2 '            BAZ=${{   secrets.BAZ   }}' "$LIST")"
assert_red "wide spacing variant is detected" \
  --contains "secrets.BAZ, which is not in the allow-list" -- python3 "$GUARD" --root "$R"

R="$(make_case bracket "            QUX=\${{ secrets['QUX'] }}" "$LIST")"
assert_red "unparseable secrets form inside build-args fails closed" \
  --contains "cannot parse" -- python3 "$GUARD" --root "$R"

R="$(make_case stale '' "$LIST
GONE  # was a public verification id once")"
assert_red "stale allow-list entry -> 1" \
  --contains "stale entry GONE" -- python3 "$GUARD" --root "$R"

R="$(make_case noreason '' 'SITE_KEY  # short')"
assert_red "entry with a reason under 10 chars -> 1" \
  --contains "has no reason" -- python3 "$GUARD" --root "$R"

# Same-line value and a folded indicator in a composite action.
R="$(make_case action '' "$LIST")"
mkdir -p "$R/.github/actions/build"
cat >"$R/.github/actions/build/action.yml" <<'EOF'
runs:
  using: composite
  steps:
    - uses: docker/build-push-action@v6
      with:
        build-args: INLINE=${{ secrets.INLINE }}
    - uses: docker/build-push-action@v6
      with:
        build-args: >-
          FOLDED=${{ secrets.FOLDED }}
EOF
assert_red "same-line and folded build-args in .github/actions/**/action.yml are scanned" \
  --contains "action.yml:6: build-arg substitutes secrets.INLINE" \
  --contains "action.yml:10: build-arg substitutes secrets.FOLDED" \
  -- python3 "$GUARD" --root "$R"

# ── env indirection (SR-M-1 / CR-M-1) ────────────────────────────────────────────
# make_raw <name> <allow-list body>; deploy.yml comes from stdin.
make_raw() {
  local r="$WS/$1"
  mkdir -p "$r/.github/workflows" "$r/scripts/devops"
  cat >"$r/.github/workflows/deploy.yml"
  printf '%s\n' "$2" >"$r/scripts/devops/build-arg-secrets.allowlist"
  printf '%s' "$r"
}
EMPTY='# empty allow-list'

# The security review's reproduction, verbatim shape: workflow-level env, empty allow-list.
R="$(make_raw sr_m1 "$EMPTY" <<'EOF'
name: Deploy
env:
  DB_PASS: ${{ secrets.PROD_DB_PASSWORD }}
jobs:
  build:
    steps:
      - uses: docker/build-push-action@v6
        with:
          build-args: |
            DB_PASS=${{ env.DB_PASS }}
EOF
)"
assert_red "SR-M-1: workflow-level env secret reached through \${{ env.X }} -> 1" \
  --contains "deploy.yml:10: build-arg substitutes secrets.PROD_DB_PASSWORD via env.DB_PASS (line 3)" \
  --not-contains "OK:" --not-contains "could not look" -- python3 "$GUARD" --root "$R"

R="$(make_raw job_env "$EMPTY" <<'EOF'
name: Deploy
jobs:
  build:
    env:
      TOKEN: ${{ secrets.JOB_TOKEN }}
    steps:
      - uses: docker/build-push-action@v6
        with:
          build-args: TOKEN=${{ env.TOKEN }}
EOF
)"
assert_red "job-level env secret through env.X -> 1" \
  --contains "secrets.JOB_TOKEN via env.TOKEN (line 5)" -- python3 "$GUARD" --root "$R"

R="$(make_raw step_env "$EMPTY" <<'EOF'
name: Deploy
jobs:
  build:
    steps:
      - name: Build
        env:
          TOKEN: ${{ secrets.STEP_TOKEN }}
        uses: docker/build-push-action@v6
        with:
          build-args: |
            TOKEN=${{ env.TOKEN }}
EOF
)"
assert_red "step-level env secret through env.X -> 1" \
  --contains "secrets.STEP_TOKEN via env.TOKEN (line 7)" -- python3 "$GUARD" --root "$R"

# SR-M-2 (round 2): GitHub expression contexts are case-insensitive, so `ENV.X` / `Env.X`
# reach the same env: definition and `SECRETS.X` the same secret. Each must stay red.
R="$(make_raw env_upper "$EMPTY" <<'EOF'
name: Deploy
env:
  T: ${{ secrets.UPPER_TOKEN }}
jobs:
  build:
    steps:
      - uses: docker/build-push-action@v6
        with:
          build-args: T=${{ ENV.T }}
EOF
)"
assert_red "SR-M-2: \${{ ENV.T }} (upper-case context) -> 1" \
  --contains "secrets.UPPER_TOKEN via env.T (line 3)" --not-contains "OK:" -- python3 "$GUARD" --root "$R"

R="$(make_raw env_mixed "$EMPTY" <<'EOF'
name: Deploy
env:
  T: ${{ secrets.MIXED_TOKEN }}
jobs:
  build:
    steps:
      - uses: docker/build-push-action@v6
        with:
          build-args: T=${{ Env.T }}
EOF
)"
assert_red "SR-M-2: \${{ Env.T }} (mixed-case context) -> 1" \
  --contains "secrets.MIXED_TOKEN via env.T (line 3)" --not-contains "OK:" -- python3 "$GUARD" --root "$R"

R="$(make_raw env_upper_def "$EMPTY" <<'EOF'
name: Deploy
env:
  T: ${{ SECRETS.DEF_TOKEN }}
jobs:
  build:
    steps:
      - uses: docker/build-push-action@v6
        with:
          build-args: T=${{ env.T }}
EOF
)"
assert_red "SR-M-2: upper-case SECRETS. inside the env definition -> 1" \
  --contains "secrets.DEF_TOKEN via env.T (line 3)" --not-contains "OK:" -- python3 "$GUARD" --root "$R"

R="$(make_raw chain "$EMPTY" <<'EOF'
name: Deploy
env:
  BASE: ${{ secrets.DEEP }}
jobs:
  build:
    env:
      MID: ${{ env.BASE }}
    steps:
      - uses: docker/build-push-action@v6
        env:
          TOP: ${{ env.MID }}
        with:
          build-args: TOP=${{ env.TOP }}
EOF
)"
assert_red "double indirection step -> job -> workflow env is followed -> 1" \
  --contains "secrets.DEEP via env.TOP (line 11) via env.MID (line 7) via env.BASE (line 3)" \
  -- python3 "$GUARD" --root "$R"

R="$(make_raw shadow_literal "$EMPTY" <<'EOF'
name: Deploy
env:
  MODE: ${{ secrets.WORKFLOW_MODE }}
jobs:
  build:
    steps:
      - uses: docker/build-push-action@v6
        env:
          MODE: enforcing
        with:
          build-args: MODE=${{ env.MODE }}
EOF
)"
assert_green "step literal shadows a workflow-level secret (nearest env wins) -> 0" \
  --contains "secret substitutions: 0" --contains "OK:" -- python3 "$GUARD" --root "$R"

R="$(make_raw shadow_secret "$EMPTY" <<'EOF'
name: Deploy
env:
  MODE: enforcing
jobs:
  build:
    steps:
      - uses: docker/build-push-action@v6
        env:
          MODE: ${{ secrets.STEP_MODE }}
        with:
          build-args: MODE=${{ env.MODE }}
EOF
)"
assert_red "step secret shadows a workflow-level literal -> 1" \
  --contains "secrets.STEP_MODE via env.MODE (line 9)" -- python3 "$GUARD" --root "$R"

R="$(make_raw other_job "$EMPTY" <<'EOF'
name: Deploy
jobs:
  prep:
    env:
      KEY: ${{ secrets.OTHER_JOB }}
    steps:
      - run: true
  build:
    steps:
      - uses: docker/build-push-action@v6
        with:
          build-args: KEY=${{ env.KEY }}
EOF
)"
assert_red "env defined only in a DIFFERENT job is unresolved -> 2 (fail closed)" \
  --contains "could not look" \
  --contains "deploy.yml:12: env.KEY is not defined in any enclosing env: of .github/workflows/deploy.yml" \
  -- python3 "$GUARD" --root "$R"
python3 "$GUARD" --root "$R" >/dev/null
rc=$?
assert_green "unresolved env.X exits exactly 2" -- test "$rc" = 2

R="$(make_raw odd_env "$EMPTY" <<'EOF'
name: Deploy
jobs:
  build:
    steps:
      - uses: docker/build-push-action@v6
        with:
          build-args: KEY=${{ env['KEY'] }}
EOF
)"
assert_red "unparseable env['X'] in build-args fails -> 1" \
  --contains "cannot parse" -- python3 "$GUARD" --root "$R"

R="$(make_raw listed_via_env 'SITE_KEY  # Turnstile site key: public by design' <<'EOF'
name: Deploy
env:
  CRM_CSP_MODE: enforcing
  SITE_KEY: ${{ secrets.SITE_KEY }}
jobs:
  build:
    steps:
      - uses: docker/build-push-action@v6
        with:
          build-args: |
            SITE_KEY=${{ env.SITE_KEY }}
            CRM_CSP_MODE=${{ env.CRM_CSP_MODE }}
          tags: ${{ env.NOT_DEFINED_BUT_NOT_A_BUILD_ARG }}
EOF
)"
assert_green "allow-listed secret via env counts as used (not stale); literal env ok; tags ignored" \
  --contains "secret substitutions: 1" --contains "SITE_KEY  listed  (via env.SITE_KEY (line 4))" \
  --contains "OK:" --not-contains "stale" -- python3 "$GUARD" --root "$R"

# ── run: docker build --build-arg (CR-M-1) ──────────────────────────────────────
R="$(make_raw run_literal "$EMPTY" <<'EOF'
name: Deploy
jobs:
  build:
    steps:
      - uses: docker/build-push-action@v6
        with:
          build-args: A=1
      - run: |
          echo "${{ secrets.NOT_A_BUILD_ARG }}"
          docker buildx build \
            --build-arg "TOKEN=${{ secrets.RUN_TOKEN }}" \
            -t img .
EOF
)"
assert_red "run: docker buildx build --build-arg with a literal secret (continued line) -> 1" \
  --contains "deploy.yml:10: build-arg substitutes secrets.RUN_TOKEN" \
  --not-contains "NOT_A_BUILD_ARG" -- python3 "$GUARD" --root "$R"

R="$(make_raw run_shell "$EMPTY" <<'EOF'
name: Deploy
jobs:
  build:
    steps:
      - uses: docker/build-push-action@v6
        with:
          build-args: A=1
      - env:
          TOKEN: ${{ secrets.SHELL_TOKEN }}
          PLAIN: hello
        run: docker build --build-arg=TOKEN=$TOKEN --build-arg PLAIN=${PLAIN} --build-arg SHA=$GITHUB_SHA .
      - env:
          BARE: ${{ secrets.BARE_TOKEN }}
        run: docker image build --build-arg BARE -t x .
EOF
)"
assert_red "run: shell \$VAR and bare --build-arg NAME resolved through step env -> 1" \
  --contains "secrets.SHELL_TOKEN via env.TOKEN (line 9)" \
  --contains "secrets.BARE_TOKEN via env.BARE (line 13)" \
  --contains "run: lines with --build-arg: 2" --not-contains "could not look" \
  -- python3 "$GUARD" --root "$R"

R="$(make_raw run_clean "$EMPTY" <<'EOF'
name: Deploy
jobs:
  build:
    steps:
      - uses: docker/build-push-action@v6
        with:
          build-args: A=1
      - env:
          TOKEN: ${{ secrets.LOGIN_TOKEN }}
        run: |
          # docker build-arg in a comment is not a command
          echo "$TOKEN" | docker login ghcr.io -u x --password-stdin
          docker build --build-arg SHA=$GITHUB_SHA -t "$TOKEN" .
EOF
)"
assert_green "run: secret used outside --build-arg and a commented 'docker build-arg' are ignored -> 0" \
  --contains "run: lines with --build-arg: 1" --contains "OK:" --not-contains "LOGIN_TOKEN" \
  -- python3 "$GUARD" --root "$R"

R="$(make_raw run_hop2 "$EMPTY" <<'EOF'
name: Deploy
jobs:
  build:
    steps:
      - uses: docker/build-push-action@v6
        with:
          build-args: A=1
      - env:
          TOKEN: ${{ env.UNDEFINED_SECOND_HOP }}
        run: docker build --build-arg T=$TOKEN .
EOF
)"
assert_red "run: shell \$VAR whose env entry refers to an undefined env.X fails closed -> 2" \
  --contains "could not look" --contains "env.UNDEFINED_SECOND_HOP is not defined" \
  -- python3 "$GUARD" --root "$R"

R="$(make_raw run_indirect "$EMPTY" <<'EOF'
name: Deploy
jobs:
  build:
    steps:
      - uses: docker/build-push-action@v6
        with:
          build-args: A=1
      - env:
          TOKEN: ${{ secrets.ARGS_TOKEN }}
          CTOKEN: ${{ secrets.COMPOSE_TOKEN }}
        run: |
          ARGS="--build-arg T=$TOKEN"
          docker build $ARGS .
          docker compose build --build-arg C=${CTOKEN}
EOF
)"
assert_red "run: --build-arg collected in a variable and in docker compose build are checked -> 1" \
  --contains "secrets.ARGS_TOKEN via env.TOKEN" --contains "secrets.COMPOSE_TOKEN via env.CTOKEN" \
  -- python3 "$GUARD" --root "$R"

R="$(make_raw run_unresolved "$EMPTY" <<'EOF'
name: Deploy
jobs:
  build:
    steps:
      - uses: docker/build-push-action@v6
        with:
          build-args: A=1
      - run: docker build --build-arg V=${{ env.UNDEFINED_RUN_SIDE }} .
EOF
)"
assert_red "run: unresolved \${{ env.X }} in --build-arg fails closed -> 2" \
  --contains "could not look" --contains "env.UNDEFINED_RUN_SIDE is not defined" \
  -- python3 "$GUARD" --root "$R"

mkdir -p "$WS/empty/scripts/devops"
assert_red "no workflow files -> 2" \
  --contains "could not look" --contains "no workflow files" -- python3 "$GUARD" --root "$WS/empty"

R="$WS/noblocks"
mkdir -p "$R/.github/workflows" "$R/scripts/devops"
printf 'name: Deploy\n# build-args: only in a comment\njobs: {}\n' >"$R/.github/workflows/deploy.yml"
printf '%s\n' "$LIST" >"$R/scripts/devops/build-arg-secrets.allowlist"
assert_red "deploy.yml without build-args blocks -> 2" \
  --contains "could not look" --contains "zero \`build-args:\` blocks" -- python3 "$GUARD" --root "$R"

R="$(make_case nolist '' "$LIST")"
rm "$R/scripts/devops/build-arg-secrets.allowlist"
assert_red "missing allow-list -> 2" \
  --contains "could not look" --contains "cannot read allow-list" -- python3 "$GUARD" --root "$R"

python3 "$GUARD" --root "$WS/new" >/dev/null
rc=$?
python3 "$GUARD" --root "$WS/empty" >/dev/null
rc2=$?
assert_green "exit codes are exactly 1 (violation) and 2 (could not look)" -- test "$rc:$rc2" = "1:2"

assert_green "real repo -> 0" --contains "OK:" -- python3 "$GUARD"

guard_test_summary "test-check-build-arg-secrets"
