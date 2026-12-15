#!/usr/bin/env bash
# test-ci-wiring-russian-scan.sh — structural pin for the Cyrillic scan in CI (backlog 269).
#
# check-no-russian-letters.mjs runs in CI only because a step of the `quality_core` job in
# .github/workflows/ci.yml invokes it. Before this test nothing tied it there: delete or
# comment out that step and the scan goes quiet without anything failing — a guard that
# reports nothing and looks healthy. Same shape as test-check-prod-ddl-wiring.sh /
# test-check-db-push-guard-wiring.sh, which pin their own wiring.
#
# The checker asserts, on the REAL ci.yml:
#   1. a step in job `quality_core` has a non-comment `run:` line that is exactly
#      `node scripts/devops/check-no-russian-letters.mjs` (no flags: `--report` never fails);
#   2. that step's `if:` also enables it on `claude_docs`, so a PR changing only `.md`
#      under `.claude/**` is still scanned in the PR run, not only after merge.
# The negative cases run the same checker against mutated copies of the real file.
set -u
SELF_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$SELF_DIR/lib/harness.sh"

CI_YML="$REPO_ROOT/.github/workflows/ci.yml"

WS="$(guard_test_workspace)"
trap 'rm -rf "$WS"' EXIT

# $1 = path to a ci.yml -> exit 0 and "OK: ..." when wired, exit 1 and "FAIL: ..." otherwise.
check_wiring() {
  python3 - "$1" <<'PY'
import re, sys

path = sys.argv[1]
try:
    lines = open(path, encoding="utf-8").read().splitlines()
except OSError as e:
    print(f"FAIL: cannot read {path}: {e}")
    sys.exit(1)

SCAN = "node scripts/devops/check-no-russian-letters.mjs"
job = None
in_jobs = False
steps = []  # (job, [lines])
cur = None
for line in lines:
    if re.match(r"^jobs:\s*$", line):
        in_jobs = True
        continue
    if not in_jobs:
        continue
    m = re.match(r"^  ([A-Za-z0-9_-]+):\s*$", line)
    if m:
        job = m.group(1)
        cur = None
        continue
    if re.match(r"^      - ", line):
        cur = [line]
        steps.append((job, cur))
        continue
    if cur is not None and (line.startswith("        ") or line.strip() == ""):
        cur.append(line)
    elif cur is not None and not line.startswith("      "):
        cur = None

wired = []
for j, body in steps:
    code = [l for l in body if not l.strip().startswith("#")]
    for l in code:
        s = re.sub(r"^\s*-?\s*", "", l)
        if s.startswith("run:"):
            s = s[len("run:"):].strip()
        if s.rstrip() == SCAN:
            wired.append((j, code))
            break

in_core = [c for j, c in wired if j == "quality_core"]
if not in_core:
    where = sorted({j for j, _ in wired})
    print(f"FAIL: no step in job quality_core runs '{SCAN}'" + (f" (found only in: {where})" if where else ""))
    sys.exit(1)
ifs = [l for l in in_core[0] if re.match(r"^\s*(-\s*)?if:", l)]
if not ifs or "claude_docs" not in ifs[0]:
    print("FAIL: the Cyrillic scan step's if: does not include claude_docs (docs-only .claude PRs would skip it)")
    sys.exit(1)
print("OK: quality_core runs the Cyrillic scan, also on claude_docs")
PY
}

# ── fixtures: mutated copies of the real ci.yml ────────────────────────────────
mutate() {
  local name="$1" script="$2"
  local out="$WS/$name.yml"
  sed -E "$script" "$CI_YML" >"$out"
  printf '%s' "$out"
}

REMOVED="$(mutate removed '\#^ *run: node scripts/devops/check-no-russian-letters\.mjs *$#d')"
COMMENTED="$(mutate commented 's#^( *)run: node scripts/devops/check-no-russian-letters\.mjs *$#\1run: echo skipped \# node scripts/devops/check-no-russian-letters.mjs#')"
REPORT_ONLY="$(mutate report-only 's#^( *run: node scripts/devops/check-no-russian-letters\.mjs) *$#\1 --report#')"
NO_CLAUDE="$(mutate no-claude "/name: No Russian letters in api literals/{n;s#if: .*#if: steps.scope.outputs.code == 'true'#;}")"

assert_green "real ci.yml wires the Cyrillic scan into quality_core (with claude_docs)" \
  --contains "OK: quality_core runs the Cyrillic scan" \
  -- check_wiring "$CI_YML"

assert_red "scan step's run line deleted -> red" \
  --contains "FAIL: no step in job quality_core" \
  -- check_wiring "$REMOVED"

assert_red "scan replaced by an echo that only mentions it in a comment -> red" \
  --contains "FAIL: no step in job quality_core" \
  -- check_wiring "$COMMENTED"

assert_red "scan downgraded to --report (always exit 0) -> red" \
  --contains "FAIL: no step in job quality_core" \
  -- check_wiring "$REPORT_ONLY"

assert_red "scan step no longer enabled on claude_docs -> red" \
  --contains "does not include claude_docs" \
  -- check_wiring "$NO_CLAUDE"

assert_red "ci.yml missing -> red, never a silent pass" \
  --contains "FAIL: cannot read" \
  -- check_wiring "$WS/absent.yml"

guard_test_summary "test-ci-wiring-russian-scan.sh"
