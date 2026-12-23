#!/usr/bin/env bash
# test-ci-wiring-post-merge-alert-cancel.sh — structural pin for the post-merge alert condition
# (task-audit-hardening J5).
#
# `cancel-in-progress: true` cancels a running main run when the next merge lands. The aggregator
# jobs `quality`, `e2e_summary` and `mutation_summary` keep `if: always()` (they are required
# contexts: a skipped required check can count as passing), so in a cancelled run they still run,
# see `cancelled` legs and fail. With `always()` the `post_merge_alert` job then read those failures
# and opened a false "CI is red on main" alert (runs 51334268378, 51341323172, 51348144580).
# `!cancelled()` skips the alert job when the whole run was cancelled. A leg cut by its own
# `timeout-minutes` leaves `cancelled()` false in dependent jobs (measured: run 51371263528), so a
# timed-out leg behind an aggregator still alerts; `timing_specs` has no aggregator and reads
# `inconclusive`.
#
# The checker asserts, on the REAL ci.yml:
#   1. job `post_merge_alert` has a job-level `if:` that, whitespace-collapsed, is EXACTLY the
#      expected expression: one `${{ }}` pair from the first to the last character (text after the
#      braces makes GitHub read a non-empty string, i.e. always true), `!cancelled()` with no other
#      status function, and the main-only, non-PR and dispatch-ref guards;
#      The scalar style is pinned: strip chomping only (`>-`);
#   2. jobs `quality`, `e2e_summary`, `mutation_summary` keep their exact `always()` conditions;
#   3. the workflow concurrency group keys on the checked-out ref, so a dispatch on main with another
#      `inputs.ref` cannot cancel main's own run.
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

EXPECTED_ALERT_IF = (
    "${{ !cancelled() && github.ref == 'refs/heads/main' && "
    "github.event_name != 'pull_request' && "
    "(github.event_name != 'workflow_dispatch' || inputs.ref == '' || inputs.ref == 'main') }}"
)
EXPECTED_ALERT_STYLE = ">-"
EXPECTED_AGGREGATORS = {
    "quality": "always()",
    "e2e_summary": "always() && needs.e2e.result != 'skipped'",
    "mutation_summary": "always() && needs.mutation.result != 'skipped'",
}
EXPECTED_GROUP = (
    "ci-${{ github.ref }}-${{ (inputs.ref == '' || inputs.ref == 'main') && 'main' || inputs.ref }}"
)

def scalar(i, value, field_indent):
    """Value of a key at line i: inline, or a block scalar (`>-`, `|`, ...) taking every following
    line indented deeper than the key. Returns (value, last line index)."""
    if re.fullmatch(r"[>|][+-]?", value):
        parts = []
        deeper = re.compile(r"^ {%d,}\S" % (field_indent + 1))
        while i + 1 < len(lines) and (lines[i + 1].strip() == "" or deeper.match(lines[i + 1])):
            i += 1
            parts.append(lines[i].strip())
        value = " ".join(p for p in parts if p)
    return value, i

# Job-level `if:` per job under top-level `jobs:` (2-space job keys, 4-space job fields), and the
# workflow-level `concurrency.group`.
conds = {}
styles = {}  # job -> block-scalar indicator, or "inline"
group = None
section = None
job = None
i = 0
while i < len(lines):
    line = lines[i]
    top = re.match(r"^([A-Za-z_][A-Za-z0-9_-]*):", line)
    if top:
        section = top.group(1)
        job = None
    elif section == "jobs":
        m = re.match(r"^  ([A-Za-z0-9_-]+):\s*$", line)
        if m:
            job = m.group(1)
        else:
            m = re.match(r"^    if:\s*(.*)$", line)
            if m and job:
                raw = m.group(1).strip()
                styles[job] = raw if re.fullmatch(r"[>|][+-]?", raw) else "inline"
                conds[job], i = scalar(i, raw, 4)
    elif section == "concurrency":
        m = re.match(r"^  group:\s*(.*)$", line)
        if m:
            group, i = scalar(i, m.group(1).strip(), 2)
    i += 1

def norm(s):
    return re.sub(r"\s+", " ", s).strip() if s is not None else None

errors = []
if "post_merge_alert" not in conds:
    errors.append("job post_merge_alert has no job-level if:")
elif norm(conds["post_merge_alert"]) != EXPECTED_ALERT_IF:
    errors.append(
        "post_merge_alert if: is not the expected expression\n"
        f"  expected: {EXPECTED_ALERT_IF}\n  actual:   {norm(conds['post_merge_alert'])}"
    )
if "post_merge_alert" in styles and styles["post_merge_alert"] != EXPECTED_ALERT_STYLE:
    errors.append(
        f"post_merge_alert if: scalar style is {styles['post_merge_alert']}, "
        f"expected {EXPECTED_ALERT_STYLE} (strip chomping only)"
    )
for agg, want in EXPECTED_AGGREGATORS.items():
    c = norm(conds.get(agg))
    if c != want:
        errors.append(f"required aggregator {agg} if: is not exactly {want}: {c}")
if norm(group) != EXPECTED_GROUP:
    errors.append(
        "concurrency group does not key on the checked-out ref\n"
        f"  expected: {EXPECTED_GROUP}\n  actual:   {norm(group)}"
    )

if errors:
    for e in errors:
        print(f"FAIL: {e}")
    sys.exit(1)
print("OK: post_merge_alert if: is the expected !cancelled() expression (>-); "
      "quality, e2e_summary, mutation_summary keep their exact always() conditions; "
      "concurrency keys on the checked-out ref")
PY
}

# mutate <name> <sed-script> -> path of a copy of the real ci.yml with the edit applied.
# Fails the test when the edit changed nothing, so a red case can never pass vacuously.
mutate() {
  local out="$WS/$1.yml"
  sed -E "$2" "$CI_YML" >"$out"
  if cmp -s "$CI_YML" "$out"; then
    echo "harness: mutation '$1' did not change ci.yml" >&2
    exit 2
  fi
  printf '%s' "$out"
}

# Every alert-job edit is scoped to the job, from its key to its `permissions:` line.
ALERT='/^  post_merge_alert:$/,/^    permissions:/'

OLD_ALWAYS="$(mutate old-always "$ALERT"'s#\$\{\{ !cancelled\(\) && #${{ always() \&\& #')" || exit 2
BOTH="$(mutate both "$ALERT"'s#\$\{\{ !cancelled\(\) && #${{ always() \&\& !cancelled() \&\& #')" || exit 2
WITH_SUCCESS="$(mutate with-success "$ALERT"'s#\$\{\{ !cancelled\(\) && #${{ !cancelled() \&\& success() \&\& #')" || exit 2
WITH_NOT_FAILURE="$(mutate with-not-failure "$ALERT"'s#\$\{\{ !cancelled\(\) && #${{ !cancelled() \&\& !failure() \&\& #')" || exit 2
TRAILING_TEXT="$(mutate trailing-text "$ALERT"'{s#\$\{\{ !cancelled\(\) && #${{ !cancelled() }} \&\& #;s#inputs\.ref == '"'main'"'\) \}\}$#inputs.ref == '"'main'"')#;}')" || exit 2
NO_MAIN="$(mutate no-main "$ALERT"'s# github\.ref == '"'refs/heads/main'"' &&##')" || exit 2
NO_NON_PR="$(mutate no-non-pr "$ALERT"'{/^ +github\.event_name != '"'pull_request'"' &&$/d;}')" || exit 2
NO_DISPATCH_REF="$(mutate no-dispatch-ref "$ALERT"'{s#(github\.event_name != '"'pull_request'"') &&$#\1 }}#;/^ +\(github\.event_name != '"'workflow_dispatch'"'/d;}')" || exit 2
NO_IF="$(mutate no-if "$ALERT"'{/^    if: >-$/,/\}\}$/d;}')" || exit 2
RENAMED="$(mutate renamed 's#^  post_merge_alert:$#  post_merge_alarm:#')" || exit 2
QUALITY_OFF="$(mutate quality-off '/^  quality:$/,/^    if:/s#^    if: always\(\)$#    if: ${{ !cancelled() }}#')" || exit 2
E2E_OFF="$(mutate e2e-off '/^  e2e_summary:$/,/^    if:/s#^    if: always\(\) && #    if: !cancelled() \&\& #')" || exit 2
MUTATION_OFF="$(mutate mutation-off '/^  mutation_summary:$/,/^    if:/s#^    if: always\(\) && #    if: !cancelled() \&\& #')" || exit 2
STYLE_FOLD="$(mutate style-fold "$ALERT"'s#^    if: >-$#    if: >#')" || exit 2
STYLE_LITERAL="$(mutate style-literal "$ALERT"'s#^    if: >-$#    if: |#')" || exit 2
STYLE_KEEP="$(mutate style-keep "$ALERT"'s#^    if: >-$#    if: >+#')" || exit 2
QUALITY_FALSE="$(mutate quality-false '/^  quality:$/,/^    if:/s#^    if: always\(\)$#    if: always() \&\& false#')" || exit 2
OLD_GROUP="$(mutate old-group 's#^  group: ci-\$\{\{ github\.ref \}\}-.*$#  group: ci-${{ github.ref }}#')" || exit 2

assert_green "real ci.yml: exact alert if:, aggregators keep always(), group keys on the ref" \
  --contains "OK: post_merge_alert if: is the expected !cancelled() expression (>-)" \
  -- check_wiring "$CI_YML"

NOT_EXPECTED="post_merge_alert if: is not the expected expression"
assert_red "alert job back on always() (the false-alarm condition) -> red" \
  --contains "$NOT_EXPECTED" -- check_wiring "$OLD_ALWAYS"
assert_red "alert job with always() && !cancelled() -> red" \
  --contains "$NOT_EXPECTED" -- check_wiring "$BOTH"
assert_red "alert job with !cancelled() && success() (no alert on a failed leg) -> red" \
  --contains "$NOT_EXPECTED" -- check_wiring "$WITH_SUCCESS"
assert_red "alert job with !cancelled() && !failure() (no alert on a failed leg) -> red" \
  --contains "$NOT_EXPECTED" -- check_wiring "$WITH_NOT_FAILURE"
assert_red "text after the closing braces (an always-true string) -> red" \
  --contains "$NOT_EXPECTED" -- check_wiring "$TRAILING_TEXT"
assert_red "main-only guard dropped -> red" \
  --contains "$NOT_EXPECTED" -- check_wiring "$NO_MAIN"
assert_red "non-PR guard dropped -> red" \
  --contains "$NOT_EXPECTED" -- check_wiring "$NO_NON_PR"
assert_red "dispatch-ref guard dropped -> red" \
  --contains "$NOT_EXPECTED" -- check_wiring "$NO_DISPATCH_REF"
assert_red "alert job without an if: -> red" \
  --contains "job post_merge_alert has no job-level if:" -- check_wiring "$NO_IF"
assert_red "alert job renamed -> red" \
  --contains "job post_merge_alert has no job-level if:" -- check_wiring "$RENAMED"
STYLE_MSG="post_merge_alert if: scalar style is"
assert_red "alert if: in folded style > (keep the final newline) -> red" \
  --contains "$STYLE_MSG >," -- check_wiring "$STYLE_FOLD"
assert_red "alert if: in literal style | -> red" \
  --contains "$STYLE_MSG |," -- check_wiring "$STYLE_LITERAL"
assert_red "alert if: in folded keep style >+ -> red" \
  --contains "$STYLE_MSG >+," -- check_wiring "$STYLE_KEEP"
assert_red "aggregator quality moved to !cancelled() -> red" \
  --contains "required aggregator quality if: is not exactly always()" -- check_wiring "$QUALITY_OFF"
assert_red "aggregator quality as always() && false -> red" \
  --contains "required aggregator quality if: is not exactly always(): always() && false" -- check_wiring "$QUALITY_FALSE"
assert_red "aggregator e2e_summary moved to !cancelled() -> red" \
  --contains "required aggregator e2e_summary if: is not exactly" -- check_wiring "$E2E_OFF"
assert_red "aggregator mutation_summary moved to !cancelled() -> red" \
  --contains "required aggregator mutation_summary if: is not exactly" -- check_wiring "$MUTATION_OFF"
assert_red "concurrency group back to ci-\${{ github.ref }} -> red" \
  --contains "concurrency group does not key on the checked-out ref" -- check_wiring "$OLD_GROUP"
assert_red "ci.yml missing -> red, never a silent pass" \
  --contains "FAIL: cannot read" -- check_wiring "$WS/absent.yml"

guard_test_summary "test-ci-wiring-post-merge-alert-cancel.sh"
