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
console.log(a === b ? 'ORDER_OK' : 'ORDER_BAD ' + a + ' ' + b)
process.exit(a === b ? 0 : 1)"

assert_green "fnv1a32 matches the FNV-1a 32-bit reference vectors" \
  --contains 'FNV_OK' \
  -- node --input-type=module -e "
import { fnv1a32 } from '$GUARD'
const ok = fnv1a32('') === 0x811c9dc5 && fnv1a32('a') === 0xe40c292c && fnv1a32('foobar') === 0xbf9cf968
console.log(ok ? 'FNV_OK' : 'FNV_BAD')
process.exit(ok ? 0 : 1)"

assert_green "rotationSlice: a file's slice is (fnv1a32(prefix + path) % N) + 1" \
  --contains 'HASH_OK' \
  -- node --input-type=module -e "
import { fnv1a32, rotationSlice } from '$GUARD'
const files = $FILES
const ok = [1, 2, 3, 4, 5, 6, 7].every((k) =>
  JSON.stringify(rotationSlice(files, k, 7, 'apps/api/')) ===
  JSON.stringify([...files].sort().filter((f) => (fnv1a32('apps/api/' + f) % 7) + 1 === k)))
console.log(ok ? 'HASH_OK' : 'HASH_BAD')
process.exit(ok ? 0 : 1)"

# PR #1656 review CR-H-2: with the old sorted-index slicing, a file added ahead
# of F moved F to another slice, so churn could starve F forever.
assert_green "rotationSlice: adding/removing files that sort before F never moves F's slice" \
  --contains 'STABLE_OK' \
  -- node --input-type=module -e "
import { rotationSlice } from '$GUARD'
const sliceOf = (list, f) => [1, 2, 3, 4, 5, 6, 7].filter((k) => rotationSlice(list, k, 7, 'apps/api/').includes(f))
const files = $FILES
const grown = ['0.ts', '00/a.ts', 'a0.ts', 'b.spec-helper.ts', ...files]
const shrunk = files.filter((f) => f !== 'a.ts' && f !== 'b.ts')
const ok = shrunk.every((f) => {
  const a = sliceOf(files, f), b = sliceOf(grown, f), c = sliceOf(shrunk, f)
  return a.length === 1 && JSON.stringify(a) === JSON.stringify(b) && JSON.stringify(a) === JSON.stringify(c)
})
console.log(ok ? 'STABLE_OK' : 'STABLE_BAD')
process.exit(ok ? 0 : 1)"

assert_green "planFull: every eligible @crm/api file lands in exactly one of the 7 slices" \
  --contains 'API_PARTITION_OK' \
  -- node --input-type=module -e "
import { planFull } from '$GUARD'
const seen = new Map()
let total = -1
for (let k = 1; k <= 7; k++) {
  const e = planFull({ k, n: 7 }).plan.find((p) => p.pkg.name === '@crm/api')
  total = e.filesTotal
  for (const f of e.patterns) seen.set(f, (seen.get(f) || 0) + 1)
}
const ok = total > 0 && seen.size === total && [...seen.values()].every((c) => c === 1)
console.log(ok ? 'API_PARTITION_OK ' + total : 'API_PARTITION_BAD ' + seen.size + '/' + total)
process.exit(ok ? 0 : 1)"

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

# CR-L-1: an empty slice fails loud. k is the first slice of 1000 that is empty
# for @crm/shared today (5/1000 at the time of writing), so the case does not
# turn flaky when a file starts hashing into slice 5.
EMPTY_K=$(cd "$REPO_ROOT" && node --input-type=module -e "
import { planFull } from '$GUARD'
for (let k = 5; k <= 1000; k++) {
  const e = planFull({ k, n: 1000 }).plan.find((p) => p.pkg.name === '@crm/shared')
  if (e.files === 0) { console.log(k); break }
}")
assert_red "empty rotation slice ($EMPTY_K/1000 on @crm/shared) exits non-zero, naming package and slice" \
  --contains "rotation $EMPTY_K/1000 selects 0 files in @crm/shared" \
  -- env MUTATION_ROTATION="$EMPTY_K/1000" MUTATION_PACKAGES=@crm/shared node "$GUARD" --full

# CR-H-1: post-merge-alert.sh (DRY_RUN) never closes mutants-surviving on a
# partial (rotated) night; only a full clean run closes it.
ALERT="$GUARD_DIR/post-merge-alert.sh"
COV='rotation 3/7 — @crm/api: 69 of 688 files; @crm/web: 69 of 492 files (shared, inference: full)'
# The dry-run prints gh args with `printf %q`, which escapes spaces on bash 5 (CI) but not
# on macOS bash 3.2; strip the backslashes so the substring checks match on both.
alert() {
  local out rc
  out=$(env DRY_RUN=1 KIND=mutation ALERT_REPO=o/r COMMIT_SHA=abc1234 RUN_URL=https://run "$@" bash "$ALERT" 2>&1)
  rc=$?
  printf '%s\n' "${out//\\/}"
  return "$rc"
}

assert_green "alert: rotated clean night + open issue -> comment 'slice 3/7 clean' with coverage, no close" \
  --contains 'issue comment 42' --contains 'slice 3/7 clean' --contains '69 of 688 files' \
  --contains 'stays open until a full run is clean' --not-contains 'issue close' \
  -- alert RESULT=success DRY_RUN_OPEN_ISSUE=42 MUTATION_COVERAGE="$COV"

assert_green "alert: rotated clean night + no open issue -> opens nothing" \
  --contains 'nothing to do' --not-contains 'issue comment' --not-contains 'issue create' --not-contains 'issue close' \
  -- alert RESULT=success DRY_RUN_OPEN_ISSUE= MUTATION_COVERAGE="$COV"

assert_green "alert: unknown-coverage clean night + open issue -> comment, no close" \
  --contains 'issue comment 42' --contains 'partial run clean' --not-contains 'issue close' \
  -- alert RESULT=success DRY_RUN_OPEN_ISSUE=42 MUTATION_COVERAGE='coverage unknown — rotation.json could not be read'

assert_green "alert: full clean run + open issue -> close, text says full run" \
  --contains 'issue close 42' --contains 'every package, no rotation' \
  -- alert RESULT=success DRY_RUN_OPEN_ISSUE=42 MUTATION_COVERAGE=

assert_green "alert: rotated night with survivors + no open issue -> create, body carries the coverage" \
  --contains 'issue create' --contains 'Coverage tonight: rotation 3/7' \
  -- alert RESULT=failure MUTATION_REASON=survivors FAILED_LEGS='3 surviving mutant(s)' DRY_RUN_OPEN_ISSUE= MUTATION_COVERAGE="$COV"

guard_test_summary "test-mutation-gate-rotation.sh"
