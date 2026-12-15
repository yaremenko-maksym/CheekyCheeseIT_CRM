#!/usr/bin/env bash
# test-mutation-gate-rotation.sh — pins MUTATION_ROTATION=k/N in
# scripts/devops/mutation-gate.mjs --full (backlog 150): the nightly sweeps one
# slice of 7 per night, and the 7 slices together are every eligible file.
#
# Pure-function checks on the exported rotationSlice()/planFull(), plus the
# malformed-value refusals, which run the real entry point with
# MUTATION_PACKAGES=@crm/shared — the parse happens before any other setup, so
# no Stryker run is reached. Each snippet exits 0 when the assertion holds.
set -u
SELF_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$SELF_DIR/lib/harness.sh"

GUARD="$GUARD_DIR/mutation-gate.mjs"
REPO_ROOT="$(cd "$GUARD_DIR/../.." && pwd)"

echo "== test-mutation-gate-rotation.sh =="
echo

FILES="['j.ts','a.ts','e.ts','c.ts','i.ts','b.ts','h.ts','d.ts','g.ts','f.ts']"

assert_green "rotationSlice: 7 slices of a 10-file list are disjoint and their union is the list" \
  --contains 'PARTITION_OK' \
  -- node --input-type=module -e "
import { rotationSlice } from '$GUARD'
const files = $FILES
const all = []
for (let k = 1; k <= 7; k++) all.push(...rotationSlice(files, k, 7))
const ok = all.length === files.length && new Set(all).size === files.length && files.every((f) => all.includes(f))
console.log(ok ? 'PARTITION_OK' : 'PARTITION_BAD ' + JSON.stringify(all))
process.exit(ok ? 0 : 1)"

assert_green "rotationSlice: shuffled input gives the same slice (order independence)" \
  --contains 'ORDER_OK' \
  -- node --input-type=module -e "
import { rotationSlice } from '$GUARD'
const files = $FILES
const a = JSON.stringify(rotationSlice(files, 3, 7))
const b = JSON.stringify(rotationSlice([...files].reverse(), 3, 7))
console.log(a === b && a === JSON.stringify(['c.ts', 'j.ts']) ? 'ORDER_OK' : 'ORDER_BAD ' + a + ' ' + b)
process.exit(a === b ? 0 : 1)"

assert_green "rotationSlice: k=N edge takes index N-1, 2N-1, ..." \
  --contains 'EDGE_OK' \
  -- node --input-type=module -e "
import { rotationSlice } from '$GUARD'
const s = JSON.stringify(rotationSlice($FILES, 7, 7))
console.log(s === JSON.stringify(['g.ts']) ? 'EDGE_OK' : 'EDGE_BAD ' + s)
process.exit(s === JSON.stringify(['g.ts']) ? 0 : 1)"

assert_green "rotationSlice: 1/1 is everything" \
  --contains 'ALL_OK' \
  -- node --input-type=module -e "
import { rotationSlice } from '$GUARD'
const n = rotationSlice($FILES, 1, 1).length
console.log(n === 10 ? 'ALL_OK' : 'ALL_BAD ' + n)
process.exit(n === 10 ? 0 : 1)"

for bad in 0/7 8/7 x/7 7 3/0; do
  assert_red "malformed MUTATION_ROTATION=$bad is refused, naming the value" \
    --contains "got '$bad'" \
    -- env MUTATION_ROTATION="$bad" MUTATION_PACKAGES=@crm/shared node "$GUARD" --full
done

assert_green "planFull(rotation) on @crm/shared: patterns are tracked files, filesTotal > 0" \
  --contains 'PLAN_OK' \
  -- node --input-type=module -e "
import { execFileSync } from 'node:child_process'
import { planFull } from '$GUARD'
const tracked = new Set(execFileSync('git', ['ls-files', 'packages/shared'], { cwd: '$REPO_ROOT', encoding: 'utf8' }).split('\n'))
const e = planFull({ k: 2, n: 7 }).plan.find((p) => p.pkg.name === '@crm/shared')
const ok = e && e.filesTotal > 0 && e.files === e.patterns.length && e.patterns.length > 0 &&
  e.patterns.every((p) => tracked.has('packages/shared/' + p)) && !e.patterns.some((p) => p.endsWith('.spec.ts'))
console.log(ok ? 'PLAN_OK files=' + e.files + ' of ' + e.filesTotal : 'PLAN_BAD ' + JSON.stringify(e && { files: e.files, filesTotal: e.filesTotal }))
process.exit(ok ? 0 : 1)"

assert_green "planFull() without rotation is unchanged: whole-package globs, files -1" \
  --contains 'FULL_OK' \
  -- node --input-type=module -e "
import { planFull } from '$GUARD'
const e = planFull().plan.find((p) => p.pkg.name === '@crm/shared')
const ok = e.files === -1 && e.patterns[0] === 'src/**/*.ts' && e.filesTotal === undefined
console.log(ok ? 'FULL_OK' : 'FULL_BAD')
process.exit(ok ? 0 : 1)"

guard_test_summary "test-mutation-gate-rotation.sh"
