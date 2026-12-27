#!/usr/bin/env bash
# test-mutation-gate-load-errors.sh — a mutant that makes the module throw while it is imported
# is Killed, not "NOT VERIFIED" (scripts/devops/lib/stryker-vitest-load-errors.mjs).
#
# WHY THIS EXISTS: the nightly sweep of 2026-12-22 to 2026-12-26 was red every night, and dozens of
# the mutants it listed as a tool failure had broken every spec at import. Real Stryker and Vitest run
# here on a three-file package, because the defect is in what the two tell each other.
set -u
SELF_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$SELF_DIR/lib/harness.sh"

ROOT="$(cd "$GUARD_DIR/../.." && pwd)"
PLUGIN="$GUARD_DIR/lib/stryker-vitest-load-errors.mjs"
PLAIN="$ROOT/node_modules/@stryker-mutator/vitest-runner/dist/src/index.js"

echo "== test-mutation-gate-load-errors.sh =="
echo

PKG="$(mktemp -d "${TMPDIR:-/tmp}/mutation-load-errors.XXXXXX")"
trap 'rm -rf "$PKG"' EXIT
ln -s "$ROOT/node_modules" "$PKG/node_modules"
echo '{ "name": "load-errors", "private": true, "type": "module" }' >"$PKG/package.json"
cat >"$PKG/table.mjs" <<'JS'
export const TABLE = { a: 1 }
if (!TABLE.a) throw new Error('the table is empty')
export const LABEL = 'nobody checks this'
JS
cat >"$PKG/table.test.mjs" <<'JS'
import { expect, it } from 'vitest'
import { TABLE } from './table.mjs'
it('has a', () => expect(TABLE.a).toBe(1))
JS

# Prints "<mutator> <status> tests=<testsCompleted>" per mutant, and Stryker's own output when it stops.
cat >"$PKG/run.sh" <<'SH'
cd "$(dirname "$0")" || exit 9
rm -f report.json
cat >stryker.json <<JSON
{ "mutate": ["table.mjs"], "testRunner": "vitest", "plugins": ["$1"], "coverageAnalysis": "perTest",
  "concurrency": 1, "reporters": ["json"], "jsonReporter": { "fileName": "report.json" } }
JSON
node node_modules/@stryker-mutator/core/bin/stryker.js run stryker.json >out.txt 2>&1 ||
  { cat out.txt; exit 1; }
node -e '
const [file] = Object.values(JSON.parse(require("fs").readFileSync("report.json", "utf8")).files)
for (const m of file.mutants) console.log(m.mutatorName, m.status, "tests=" + m.testsCompleted)'
SH

assert_green "the runner alone calls a mutant that breaks every import Survived, with 0 tests" \
  --contains 'ObjectLiteral Survived tests=0' -- bash "$PKG/run.sh" "$PLAIN"

assert_green "with the plugin of the gate that mutant is Killed" \
  --contains 'ObjectLiteral Killed tests=1' -- bash "$PKG/run.sh" "$PLUGIN"

assert_green "a mutant no test notices still survives" \
  --contains 'StringLiteral Survived tests=1' -- bash "$PKG/run.sh" "$PLUGIN"

assert_green "the gate runs with that plugin" \
  --contains "lib/stryker-vitest-load-errors.mjs" \
  -- grep -n "^const VITEST_RUNNER_PLUGIN = " "$GUARD_DIR/mutation-gate.mjs"

mkdir -p "$PKG/other"
cat >"$PKG/other/long.test.mjs" <<'JS'
// Larger and slower than the module's own spec, so Vitest starts with it.
import { expect, it } from 'vitest'
import { LABEL } from '../table.mjs'
it.each([1, 2, 3, 4, 5])('proves nothing about the label (%i)', async () => {
  await new Promise((resolve) => setTimeout(resolve, 100))
  expect(LABEL).not.toBe(1)
})
JS
cat >"$PKG/table.test.mjs" <<'JS'
import { expect, it } from 'vitest'
import { LABEL } from './table.mjs'
it('has a label', () => expect(LABEL).toBe('nobody checks this'))
JS
assert_green "the runner alone tries a load-time mutant against the longest spec first" \
  --contains 'StringLiteral Killed tests=6' -- bash "$PKG/run.sh" "$PLAIN"

assert_green "with the plugin the module's own spec comes first and ends the run" \
  --contains 'StringLiteral Killed tests=1' -- bash "$PKG/run.sh" "$PLUGIN"

echo "import { it } from 'vitest'; import './table.mjs'; it('loads', () => {})" >"$PKG/table.test.mjs"
assert_green "a load-time mutant that no test notices still runs every test" \
  --contains 'StringLiteral Survived tests=6' -- bash "$PKG/run.sh" "$PLUGIN"

# A second constant, and a spec further away than the long one that checks both.
cp "$PKG/table.mjs" "$PKG/one-label.mjs"
echo "export const HINT = 'nor this'" >>"$PKG/table.mjs"
mkdir "$PKG/other/deeper"
cat >"$PKG/other/deeper/both.test.mjs" <<'JS'
import { expect, it } from 'vitest'
import { HINT, LABEL } from '../../table.mjs'
it('has both', () => expect([LABEL, HINT]).toEqual(['nobody checks this', 'nor this']))
JS
assert_green "the spec that killed the last mutant of a file is tried early on the next one" \
  --contains 'StringLiteral Killed tests=7' --contains 'StringLiteral Killed tests=2' \
  -- bash "$PKG/run.sh" "$PLUGIN"
mv "$PKG/one-label.mjs" "$PKG/table.mjs"
rm -r "$PKG/other"

cat >"$PKG/flaky.test.mjs" <<'JS'
import { expect, it } from 'vitest'
import './table.mjs'
let runs = 0
it('passes the second time', () => expect(++runs).toBe(2))
JS
assert_red "the runner alone stops when a test fails once" \
  --contains 'passes the second time' -- bash "$PKG/run.sh" "$PLAIN"

assert_green "with the plugin the test gets a second try, and the mutant is still Killed" \
  --contains 'ObjectLiteral Killed' -- bash "$PKG/run.sh" "$PLUGIN"

echo "import './table.mjs'; throw new Error('this spec is broken')" >"$PKG/broken.test.mjs"
assert_red "a spec that does not load without a mutant stops the run" \
  --contains 'broken.test.mjs can be loaded' -- bash "$PKG/run.sh" "$PLUGIN"

guard_test_summary "test-mutation-gate-load-errors.sh"
