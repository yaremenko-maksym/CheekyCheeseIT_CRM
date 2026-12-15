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
