#!/usr/bin/env bash
# check-test-scripts-wired.sh — every tracked shell test is run by something (backlog #152).
#
# WHY: three times in one month a shell test existed, guarded something real, and
# was run by nothing: `tests/test_verify_release_signature.sh` (a guard on a HIGH,
# PR #650 SR-M-7), the 42 cases of `cross-agent-hooks-smoke.sh` (#625), and a
# nightly that stayed red for 20 days. A test nobody runs reports nothing, and that
# silence reads exactly like "green". check-guard-tests-exist.sh only asks whether
# a guard HAS a test at a fixed path; this asks the other half for every
# `test-*.sh` / `test_*.sh` the repo tracks: does anything RUN it?
#
# A tracked test is wired when one of these holds:
#   1. It is a direct child of scripts/devops/tests/ named `test-*.sh`: the glob
#      run-guard-tests.sh sweeps. The runner is read to confirm it still carries
#      that glob; if it does not, every such file is reported (fail closed).
#   2. Its repo-relative path appears on a non-comment line of run-guard-tests.sh
#      or of a .github/workflows/*.yml|*.yaml file, or its path relative to a
#      tracked package.json's directory appears in that package.json. A path
#      inside a `#` comment line does not count: a comment runs nothing.
#   3. It is listed in scripts/devops/test-scripts-wiring-allowlist.txt as
#      `<path> <reason>` with a reason of at least 20 characters (a test run by a
#      runner this script cannot read, such as pytest inside a Docker stage).
#      An allow-list entry for a file that is no longer tracked fails: a stale
#      exception is a licence nobody re-checks (backlog 288, same disease).
#
# Fails closed when `git ls-files` errors or lists no test at all: "0 unwired"
# out of 0 read is not a pass.
#
# shortcut: a path after a trailing `# comment` on a code line still counts;
# strip inline comments if a workflow ever names a test only that way.
#
# Test: scripts/devops/tests/test-check-test-scripts-wired.sh
set -u

ROOT="${TEST_WIRING_REPO_ROOT:-$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)}"
RUNNER_REL="scripts/devops/tests/run-guard-tests.sh"
ALLOW_REL="scripts/devops/test-scripts-wiring-allowlist.txt"
RUNNER_GLOB='"$SELF_DIR"/test-*.sh'
MIN_REASON=20

echo "== check-test-scripts-wired.sh =="

if ! tracked="$(git -C "$ROOT" ls-files)"; then
  echo "FAIL: git ls-files failed in $ROOT — nothing was checked"
  exit 1
fi
tests="$(printf '%s\n' "$tracked" | grep -E '(^|/)test[-_][^/]*\.sh$' || true)"
if [ -z "$tests" ]; then
  echo "FAIL: git ls-files listed no test-*.sh / test_*.sh at all — nothing was checked"
  exit 1
fi

glob_ok=0
if [ -f "$ROOT/$RUNNER_REL" ] && grep -qF -- "$RUNNER_GLOB" "$ROOT/$RUNNER_REL"; then
  glob_ok=1
else
  echo "WARNING: $RUNNER_REL is missing or no longer globs $RUNNER_GLOB;"
  echo "         its files count as wired only if named (fail closed)."
fi

# Non-comment lines of the runner and every tracked workflow, one blob.
code_lines() { grep -vE '^[[:space:]]*#' "$1" || true; }
named_blob="$(
  [ -f "$ROOT/$RUNNER_REL" ] && code_lines "$ROOT/$RUNNER_REL"
  printf '%s\n' "$tracked" | grep -E '^\.github/workflows/[^/]+\.ya?ml$' | while IFS= read -r wf; do
    code_lines "$ROOT/$wf"
  done
)"
pkg_jsons="$(printf '%s\n' "$tracked" | grep -E '(^|/)package\.json$' || true)"

allow_paths=""
bad_allow=""
if [ -f "$ROOT/$ALLOW_REL" ]; then
  while IFS= read -r line || [ -n "$line" ]; do
    case "$line" in '' | '#'*) continue ;; esac
    path="${line%%[[:space:]]*}"
    reason="${line#"$path"}"
    reason="$(printf '%s' "$reason" | sed 's/^[[:space:]]*//')"
    if [ "${#reason}" -lt "$MIN_REASON" ]; then
      bad_allow="${bad_allow}   $path: reason missing or under $MIN_REASON characters
"
    elif ! printf '%s\n' "$tests" | grep -qxF -- "$path"; then
      bad_allow="${bad_allow}   $path: not a tracked test script any more (stale entry, prune it)
"
    else
      allow_paths="${allow_paths}${path}
"
    fi
  done <"$ROOT/$ALLOW_REL"
fi

n_total=0 n_glob=0 n_named=0 n_allow=0
unwired=""
while IFS= read -r t; do
  n_total=$((n_total + 1))
  if [ "$glob_ok" = 1 ] && printf '%s' "$t" | grep -qE '^scripts/devops/tests/test-[^/]*\.sh$'; then
    n_glob=$((n_glob + 1))
    continue
  fi
  if printf '%s\n' "$named_blob" | grep -qF -- "$t"; then
    n_named=$((n_named + 1))
    continue
  fi
  in_pkg=0
  while IFS= read -r pj; do
    [ -n "$pj" ] || continue
    dir="$(dirname "$pj")"
    rel="$t"
    [ "$dir" = "." ] || rel="${t#"$dir"/}"
    [ "$rel" != "$t" ] || [ "$dir" = "." ] || continue # not under this package
    if grep -qF -- "$rel" "$ROOT/$pj"; then
      in_pkg=1
      break
    fi
  done <<EOF
$pkg_jsons
EOF
  if [ "$in_pkg" = 1 ]; then
    n_named=$((n_named + 1))
    continue
  fi
  if printf '%s' "$allow_paths" | grep -qxF -- "$t"; then
    n_allow=$((n_allow + 1))
    continue
  fi
  unwired="${unwired}   $t
"
done <<EOF
$tests
EOF

n_unwired=$((n_total - n_glob - n_named - n_allow))
echo "   tracked test scripts: $n_total"
echo "   run by the run-guard-tests.sh glob: $n_glob"
echo "   named by a runner, workflow or package.json: $n_named"
echo "   allow-listed: $n_allow"
echo "   UNWIRED: $n_unwired"

failed=0
if [ -n "$unwired" ]; then
  failed=1
  echo
  echo "FAIL: these test scripts are run by nothing:"
  printf '%s' "$unwired"
  echo "Fix: move it under scripts/devops/tests/ as test-<name>.sh (run-guard-tests.sh sweeps it),"
  echo "name it in a workflow or package.json script, or add '<path> <reason>' to $ALLOW_REL."
fi
if [ -n "$bad_allow" ]; then
  failed=1
  echo
  echo "FAIL: invalid entries in $ALLOW_REL:"
  printf '%s' "$bad_allow"
fi
if [ "$failed" = 0 ]; then
  echo "OK: every tracked test script is run by something."
fi
exit "$failed"
