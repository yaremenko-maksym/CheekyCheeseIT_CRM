#!/usr/bin/env bash
# test-ci-wiring-post-merge-alert-cancel.sh — structural pin for the post-merge alert condition
# (task-audit-hardening J1).
#
# `cancel-in-progress: true` cancels a running main run when the next merge lands. The aggregator
# jobs `quality`, `e2e_summary` and `mutation_summary` keep `if: always()` (they are required
# contexts: a skipped required check can count as passing), so in a cancelled run they still run,
# see `cancelled` legs and fail. With `always()` the `post_merge_alert` job then read those failures
# and opened a false "CI is red on main" alert (runs 51334268378, 51341323172, 51348144580).
# `!cancelled()` skips the alert job when the whole run was cancelled; a single leg cut by its own
# `timeout-minutes` does not cancel the run, so it still alerts through its aggregator.
#
# The checker asserts, on the REAL ci.yml:
#   1. job `post_merge_alert` has an `if:` that contains `!cancelled()` and not `always()`;
#   2. jobs `quality`, `e2e_summary`, `mutation_summary` still have `always()` in their `if:`.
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

# Job-level `if:` per job under top-level `jobs:` (2-space job keys, 4-space job fields).
# A block scalar (`>-`, `|`, ...) takes every following line indented deeper than 4 spaces.
conds = {}
in_jobs = False
job = None
i = 0
while i < len(lines):
    line = lines[i]
    if re.match(r"^jobs:\s*$", line):
        in_jobs = True
    elif in_jobs and re.match(r"^\S", line) and not line.startswith("#"):
        in_jobs = False
        job = None
    elif in_jobs:
        m = re.match(r"^  ([A-Za-z0-9_-]+):\s*$", line)
        if m:
            job = m.group(1)
        else:
            m = re.match(r"^    if:\s*(.*)$", line)
            if m and job:
                value = m.group(1).strip()
                if re.fullmatch(r"[>|][+-]?", value):
                    parts = []
                    while i + 1 < len(lines) and (
                        lines[i + 1].strip() == "" or re.match(r"^ {5,}\S", lines[i + 1])
                    ):
                        i += 1
                        parts.append(lines[i].strip())
                    value = " ".join(p for p in parts if p)
                conds[job] = value
    i += 1

errors = []
alert = conds.get("post_merge_alert")
if alert is None:
    errors.append("job post_merge_alert has no job-level if:")
else:
    if "!cancelled()" not in alert:
        errors.append(f"post_merge_alert if: does not contain !cancelled(): {alert}")
    if "always()" in alert:
        errors.append(f"post_merge_alert if: still contains always(): {alert}")
for agg in ("quality", "e2e_summary", "mutation_summary"):
    c = conds.get(agg)
    if c is None or "always()" not in c:
        errors.append(f"required aggregator {agg} lost always() in its if: {c}")

if errors:
    for e in errors:
        print(f"FAIL: {e}")
    sys.exit(1)
print("OK: post_merge_alert skips cancelled runs; quality, e2e_summary, mutation_summary keep always()")
PY
}

# mutate <name> <sed-script> -> path of a copy of the real ci.yml with the edit applied.
mutate() {
  local out="$WS/$1.yml"
  sed -E "$2" "$CI_YML" >"$out"
  printf '%s' "$out"
}

# The pre-fix condition: `always()` in place of `!cancelled()` on the alert job.
OLD_ALWAYS="$(mutate old-always 's#\$\{\{ !cancelled\(\) && github\.ref#${{ always() \&\& github.ref#')"
# Both functions: `always()` still runs the job in a cancelled run.
BOTH="$(mutate both 's#\$\{\{ !cancelled\(\) && github\.ref#${{ always() \&\& !cancelled() \&\& github.ref#')"
# An aggregator moved off always(): a skipped required check can count as passing.
QUALITY_OFF="$(mutate quality-off '/^  quality:$/,/^    if:/s#^    if: always\(\)$#    if: ${{ !cancelled() }}#')"

assert_green "real ci.yml: alert skips cancelled runs, aggregators keep always()" \
  --contains "OK: post_merge_alert skips cancelled runs" \
  -- check_wiring "$CI_YML"

assert_red "alert job back on always() (the false-alarm condition) -> red" \
  --contains "post_merge_alert if: does not contain !cancelled()" \
  --contains "post_merge_alert if: still contains always()" \
  -- check_wiring "$OLD_ALWAYS"

assert_red "alert job with always() && !cancelled() -> red" \
  --contains "post_merge_alert if: still contains always()" \
  -- check_wiring "$BOTH"

assert_red "aggregator quality moved to !cancelled() -> red" \
  --contains "required aggregator quality lost always()" \
  -- check_wiring "$QUALITY_OFF"

assert_red "ci.yml missing -> red, never a silent pass" \
  --contains "FAIL: cannot read" \
  -- check_wiring "$WS/absent.yml"

guard_test_summary "test-ci-wiring-post-merge-alert-cancel.sh"
