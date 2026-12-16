#!/usr/bin/env bash
# test-check-test-scripts-wired.sh — proves scripts/devops/check-test-scripts-wired.sh
# goes RED for a tracked shell test that nothing runs (backlog #152), and GREEN once
# it is swept by the runner glob, named by a workflow / package.json, or allow-listed
# with a reason. Each case is a throwaway git repo; the last case runs the real repo.
set -u
SELF_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$SELF_DIR/lib/harness.sh"

GUARD="$GUARD_DIR/check-test-scripts-wired.sh"

WS="$(guard_test_workspace)"
trap 'rm -rf "$WS"' EXIT

# $1 = case name, then files to create (empty) and track. Echoes the repo root.
# Every repo gets a runner carrying the real glob line.
mk_repo() {
  local root="$WS/$1"
  shift
  mkdir -p "$root/scripts/devops/tests"
  printf 'for test_file in "$SELF_DIR"/test-*.sh; do :; done\n' >"$root/scripts/devops/tests/run-guard-tests.sh"
  for f in "$@"; do
    mkdir -p "$root/$(dirname "$f")"
    : >"$root/$f"
  done
  git -C "$root" init -q
  git -C "$root" add -A
  printf '%s' "$root"
}
run_in() { env TEST_WIRING_REPO_ROOT="$1" bash "$GUARD"; }
ALLOW="scripts/devops/test-scripts-wiring-allowlist.txt"

echo "== test-check-test-scripts-wired.sh =="

R="$(mk_repo glob scripts/devops/tests/test-a.sh)"
assert_green "a test-*.sh directly under scripts/devops/tests is swept by the runner glob" \
  --contains "run by the run-guard-tests.sh glob: 1" --contains "UNWIRED: 0" -- run_in "$R"

R="$(mk_repo orphan scripts/devops/tests/test-a.sh services/x/tests/test_orphan.sh)"
assert_red "a tracked test outside the glob that nothing names is reported" \
  --contains "run by nothing" --contains "services/x/tests/test_orphan.sh" --contains "UNWIRED: 1" \
  -- run_in "$R"

R="$(mk_repo underscore scripts/devops/tests/test_snake.sh)"
assert_red "test_*.sh inside scripts/devops/tests is NOT swept by the test-*.sh glob" \
  --contains "scripts/devops/tests/test_snake.sh" -- run_in "$R"

R="$(mk_repo nested scripts/devops/tests/sub/test-deep.sh)"
assert_red "a test-*.sh in a subdirectory of scripts/devops/tests is NOT swept" \
  --contains "scripts/devops/tests/sub/test-deep.sh" -- run_in "$R"

R="$(mk_repo workflow services/x/tests/test_orphan.sh)"
mkdir -p "$R/.github/workflows"
printf 'jobs:\n  t:\n    steps:\n      - run: bash services/x/tests/test_orphan.sh\n' >"$R/.github/workflows/ci.yml"
git -C "$R" add -A
assert_green "a test named on a workflow code line is wired" \
  --contains "named by a runner, workflow or package.json: 1" -- run_in "$R"

R="$(mk_repo comment services/x/tests/test_orphan.sh)"
mkdir -p "$R/.github/workflows"
printf 'jobs:\n  t:\n    steps:\n      # runs services/x/tests/test_orphan.sh\n      - run: echo hi\n' >"$R/.github/workflows/ci.yml"
git -C "$R" add -A
assert_red "a test named only inside a workflow comment is NOT wired" \
  --contains "services/x/tests/test_orphan.sh" -- run_in "$R"

R="$(mk_repo untracked-workflow services/x/tests/test_orphan.sh)"
mkdir -p "$R/.github/workflows"
printf '      - run: bash services/x/tests/test_orphan.sh\n' >"$R/.github/workflows/ci.yml"
assert_red "an untracked workflow file does not wire a test" \
  --contains "services/x/tests/test_orphan.sh" -- run_in "$R"

R="$(mk_repo pkg services/x/tests/test_orphan.sh)"
printf '{"scripts": {"test:sh": "bash tests/test_orphan.sh"}}\n' >"$R/services/x/package.json"
git -C "$R" add -A
assert_green "a test named by its package's package.json script (package-relative path) is wired" \
  --contains "UNWIRED: 0" -- run_in "$R"

R="$(mk_repo other-pkg services/x/tests/test_orphan.sh)"
mkdir -p "$R/services/y"
printf '{"scripts": {"test:sh": "bash tests/test_orphan.sh"}}\n' >"$R/services/y/package.json"
git -C "$R" add -A
assert_red "the same relative path in a DIFFERENT package's package.json does not wire it" \
  --contains "services/x/tests/test_orphan.sh" -- run_in "$R"

R="$(mk_repo allow services/x/tests/test_orphan.sh)"
printf '# header\nservices/x/tests/test_orphan.sh run by pytest inside the image build stage\n' >"$R/$ALLOW"
assert_green "an allow-listed test with a reason is accepted" \
  --contains "allow-listed: 1" --contains "OK:" -- run_in "$R"

R="$(mk_repo allow-short services/x/tests/test_orphan.sh)"
printf 'services/x/tests/test_orphan.sh pytest\n' >"$R/$ALLOW"
assert_red "an allow-list entry with a too-short reason is refused and saves nothing" \
  --contains "reason missing or under 20 characters" --contains "UNWIRED: 1" -- run_in "$R"

R="$(mk_repo allow-stale scripts/devops/tests/test-a.sh)"
printf 'services/gone/test_gone.sh run by pytest inside the image build stage\n' >"$R/$ALLOW"
assert_red "an allow-list entry for a file no longer tracked fails (stale exception)" \
  --contains "services/gone/test_gone.sh: not a tracked test script any more" -- run_in "$R"

R="$(mk_repo no-glob scripts/devops/tests/test-a.sh)"
printf 'echo runner without its glob\n' >"$R/scripts/devops/tests/run-guard-tests.sh"
assert_red "a runner that lost its glob line fails closed for every swept file" \
  --contains "no longer globs" --contains "scripts/devops/tests/test-a.sh" -- run_in "$R"

R="$(mk_repo empty README.md)"
assert_red "a repo with no tracked test script at all is not a silent pass" \
  --contains "listed no test-*.sh" -- run_in "$R"

mkdir -p "$WS/not-a-repo"
assert_red "git ls-files failing is a FAIL, not '0 unwired'" \
  --contains "git ls-files failed" -- run_in "$WS/not-a-repo"

assert_green "the real repository: every tracked test script is run by something" \
  --contains "OK: every tracked test script is run by something." \
  -- bash "$GUARD"

guard_test_summary "test-check-test-scripts-wired.sh"
