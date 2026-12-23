#!/usr/bin/env bash
# Guard test: the arm-4 verdict of scripts/devops/mutation-gate-vacuum-proof.sh.
#
# Arm 4 runs the gate against a vacuum test (renders, asserts nothing) and must find that it kills
# NOTHING. From 2026-12-18 to 2026-12-22 the nightly self-check failed "expected 8, got 6": two
# mutants TIMED OUT and the old single count read the timeouts as missing survivors. The verdict
# now asserts killed, timed out and survived separately. These cases drive `--arm4-verdict` with
# fixture Stryker reports (no Stryker run) and pin both sides:
#   - a vacuum test that really kills a mutant still turns the check red (the negative control);
#   - a timeout turns it red under its OWN name, not as a lost survivor.
set -u
SELF_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$SELF_DIR/lib/harness.sh"

GUARD="$GUARD_DIR/mutation-gate-vacuum-proof.sh"

WS="$(guard_test_workspace)"
trap 'rm -rf "$WS"' EXIT

# report <name> <status>... → path of a Stryker-shaped report with one mutant per status.
report() {
  local name="$1" mutants="" s
  shift
  for s in "$@"; do mutants="${mutants:+$mutants,}{\"status\":\"$s\"}"; done
  printf '{"files":{"PostingMarkdown.tsx":{"mutants":[%s]}}}\n' "$mutants" > "$WS/$name.json"
  printf '%s\n' "$WS/$name.json"
}

ALL_SURVIVE="$(report all-survive Survived Survived Survived Survived)"
ONE_KILLED="$(report one-killed Survived Survived Killed Survived)"
ONE_TIMEOUT="$(report one-timeout Survived Survived Timeout Survived)"

echo

assert_green "every mutant survives the vacuum test → arm 4 passes" \
  --contains "3 passed, 0 failed" \
  -- bash "$GUARD" --arm4-verdict "$ALL_SURVIVE" 4

assert_red "a vacuum test that KILLS a mutant is caught (negative control)" \
  --contains "FAIL  arm 4 — the vacuum test kills NOTHING" \
  -- bash "$GUARD" --arm4-verdict "$ONE_KILLED" 4

assert_red "a timeout fails under its own name, not as a lost survivor" \
  --contains "FAIL  arm 4 — no mutant timed out" \
  --contains "PASS  arm 4 — every mutant that finished survives it" \
  --not-contains "FAIL  arm 4 — the vacuum test kills NOTHING" \
  -- bash "$GUARD" --arm4-verdict "$ONE_TIMEOUT" 4

assert_red "a missing survivor with no timeout is still caught" \
  --contains "FAIL  arm 4 — every mutant that finished survives it" \
  -- bash "$GUARD" --arm4-verdict "$ALL_SURVIVE" 5

assert_red "wrong argument count is a usage error, not a pass" \
  -- bash "$GUARD" --arm4-verdict "$ALL_SURVIVE"

assert_red "a non-numeric expected count is a usage error, not a pass" \
  --contains "usage:" \
  -- bash "$GUARD" --arm4-verdict "$ALL_SURVIVE" four

# CR-H-1 (PR #1769): the arms write reports/mutation/-crm-web.report.json, and a leg whose
# self-check failed uploaded that fixture report as the package's. The whole script runs here in a
# throwaway repo: a stub gate writes the report and fails, and the exit trap must remove it (and
# put the component back).
REPO="$WS/repo"
mkdir -p "$REPO/scripts/devops" "$REPO/node_modules" "$REPO/packages/shared/dist" \
  "$REPO/apps/web/app/components/job-sourcing/__tests__" \
  "$REPO/apps/web/app/components/job-queue/__tests__" "$REPO/apps/web/app/test/fixtures"
cp "$GUARD" "$REPO/scripts/devops/mutation-gate-vacuum-proof.sh"
cat > "$REPO/scripts/devops/mutation-gate.mjs" <<'JS'
import { mkdirSync, writeFileSync } from 'node:fs'
mkdirSync('reports/mutation', { recursive: true })
const mutants = [{ status: 'Survived', testsCompleted: 3 }]
writeFileSync('reports/mutation/-crm-web.report.json', JSON.stringify({ files: { 'PostingMarkdown.tsx': { mutants } } }))
process.exit(1)
JS
COMPONENT_SRC='export const MARKDOWN_URL_TRANSFORM = (u) => u

const MARKDOWN_COMPONENTS: Components = {
  img: () => null,
}'
printf '%s\n' "$COMPONENT_SRC" > "$REPO/apps/web/app/components/job-sourcing/PostingMarkdown.tsx"
echo 'test' > "$REPO/apps/web/app/components/job-sourcing/__tests__/PostingMarkdown.test.tsx"
echo 'test' > "$REPO/apps/web/app/components/job-queue/__tests__/JobQueueCard.test.tsx"
echo 'vacuum' > "$REPO/apps/web/app/test/fixtures/PostingMarkdown.vacuum.tsx.txt"
echo '' > "$REPO/packages/shared/dist/index.js"
git -C "$REPO" init -q
git -C "$REPO" -c user.name=guard -c user.email=guard@example.invalid commit -q --allow-empty -m base
git -C "$REPO" add -A
git -C "$REPO" -c user.name=guard -c user.email=guard@example.invalid commit -q -m add
bash "$REPO/scripts/devops/mutation-gate-vacuum-proof.sh" > "$WS/full-run.log" 2>&1

report_gone() {
  [ ! -e "$REPO/reports/mutation/-crm-web.report.json" ] || {
    echo "left behind: reports/mutation/-crm-web.report.json ($(grep -c '^ARM:' "$WS/full-run.log") arm(s) ran)"
    return 1
  }
  [ "$(cat "$REPO/apps/web/app/components/job-sourcing/PostingMarkdown.tsx")" = "$COMPONENT_SRC" ] || {
    echo "the component was not restored"
    return 1
  }
  echo "report removed, component restored ($(grep -c '^ARM:' "$WS/full-run.log") arm(s) ran)"
}
assert_green "the exit trap removes the arms' report, so no leg can upload it as the package's" \
  --contains "report removed, component restored" \
  --not-contains "(0 arm(s) ran)" \
  -- report_gone

guard_test_summary "test-mutation-gate-vacuum-proof.sh"
