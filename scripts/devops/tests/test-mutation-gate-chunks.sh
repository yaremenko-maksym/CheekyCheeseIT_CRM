#!/usr/bin/env bash
# test-mutation-gate-chunks.sh — pins MUTATION_CHUNK=k/N in scripts/devops/mutation-gate.mjs
# --changed and its wiring in ci.yml: every changed web file is mutated by exactly one
# chunk, and no chunk can be green without having looked.
#
# The end-to-end cases run the REAL script in a fake repo whose Stryker is a stub: no
# mutation run happens here.
set -u
SELF_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$SELF_DIR/lib/harness.sh"

GUARD="$GUARD_DIR/mutation-gate.mjs"

echo "== test-mutation-gate-chunks.sh =="
echo

# ── the pure split ────────────────────────────────────────────────────────────

FILES="[
  ['app/components/a.tsx', 40], ['app/routes/z.tsx', 300], ['app/lib/axios-utils.ts', 5],
  ['app/hooks/use-x.ts', 60], ['app/components/b/c.tsx', 120], ['app/lib/utils.ts', 2],
  ['app/context/auth.tsx', 30], ['app/components/b/d.tsx', 90], ['app/routes/a.tsx', 1],
].map(([rel, lines]) => ({ rel, lines }))"

assert_green "chunkFiles: for every N, each file is in exactly one chunk and the union is the whole set" \
  --contains 'PARTITION_OK' \
  -- node --input-type=module -e "
import { chunkFiles } from '$GUARD'
const files = $FILES
const want = JSON.stringify(files.map((f) => f.rel).sort())
const bad = []
for (let size = 1; size <= files.length; size++)
  for (let n = 1; n <= 12; n++) {
    const subset = files.slice(0, size)
    const chunks = chunkFiles(subset, n)
    const got = JSON.stringify(chunks.flat().map((f) => f.rel).sort())
    if (chunks.length !== n || got !== JSON.stringify(subset.map((f) => f.rel).sort())) bad.push([size, n])
  }
console.log(bad.length === 0 && want.length > 2 ? 'PARTITION_OK' : 'PARTITION_BAD ' + JSON.stringify(bad))
process.exit(bad.length === 0 ? 0 : 1)"

assert_green "chunkFiles: input order does not change the chunks" \
  --contains 'ORDER_OK' \
  -- node --input-type=module -e "
import { chunkFiles } from '$GUARD'
const files = $FILES
const a = JSON.stringify(chunkFiles(files, 4))
const ok = a === JSON.stringify(chunkFiles([...files].reverse(), 4))
console.log(ok ? 'ORDER_OK' : 'ORDER_BAD')
process.exit(ok ? 0 : 1)"

assert_green "chunkFiles: an empty set gives N empty chunks" \
  --contains '[[],[],[],[]]' \
  -- node --input-type=module -e "
import { chunkFiles } from '$GUARD'
console.log(JSON.stringify(chunkFiles([], 4)))"

assert_green "chunkFiles: widely imported files (outside components/ and routes/) share the first chunk" \
  --contains '["app/context/auth.tsx","app/hooks/use-x.ts","app/lib/axios-utils.ts","app/lib/utils.ts"' \
  -- node --input-type=module -e "
import { chunkFiles } from '$GUARD'
console.log(JSON.stringify(chunkFiles($FILES, 4)[0].map((f) => f.rel)))"

# ── the real entry point, stub Stryker ────────────────────────────────────────

ROOT="$(guard_test_workspace)"
trap 'rm -rf "$ROOT"' EXIT
guard_test_fake_repo "$ROOT" mutation-gate.mjs
cp -R "$GUARD_DIR/lib" "$ROOT/scripts/devops/lib"
cp "$REPO_ROOT/.nvmrc" "$REPO_ROOT/package.json" "$ROOT/"
g() { git -C "$ROOT" -c user.name=t -c user.email=t@example.invalid -c commit.gpgsign=false "$@"; }
g init -q
g add -A
g commit -qm base
BASE="$(g rev-parse HEAD)"
mkdir -p "$ROOT/apps/web/app/lib" "$ROOT/apps/web/app/routes"
printf 'export const a = 1\n' >"$ROOT/apps/web/app/lib/a.ts"
printf 'export const b = 1\n' >"$ROOT/apps/web/app/routes/b.tsx"
g add apps
g commit -qm change
mkdir -p "$ROOT/node_modules/@stryker-mutator/core/bin"
# STUB=survivor writes a report with one survivor in the first mutated file; anything else
# writes no report and exits 0.
cat >"$ROOT/node_modules/@stryker-mutator/core/bin/stryker.js" <<'JS'
const fs = require('fs')
const cfg = JSON.parse(fs.readFileSync(process.argv[3], 'utf8'))
console.log('Instrumented 1 source file(s) with 1 mutant(s)')
if (process.env.STUB === 'survivor') {
  const loc = { start: { line: 1, column: 1 }, end: { line: 1, column: 5 } }
  const mutant = { id: '1', mutatorName: 'M', replacement: 'x', status: 'Survived', testsCompleted: 3, location: loc }
  const file = cfg.mutate[0].split(':')[0]
  fs.writeFileSync(cfg.jsonReporter.fileName, JSON.stringify({ files: { [file]: { mutants: [mutant] } } }))
}
JS

run_chunk() {
  local chunk="$1"
  shift
  env -u GITHUB_STEP_SUMMARY GITHUB_OUTPUT="$ROOT/out" MUTATION_BASE_SHA="$BASE" \
    MUTATION_PACKAGES="${PKG:-@crm/web}" MUTATION_CHUNK="$chunk" STUB="${STUB:-}" \
    node "$ROOT/scripts/devops/mutation-gate.mjs" "$@"
}

assert_green "an empty chunk says so and passes" \
  --contains 'chunk 1/4 — @crm/web: 0 of 2 changed file(s); files per chunk: 0 / 1 / 0 / 1' \
  --contains 'chunk 1/4 has 0 changed files' \
  --not-contains 'Instrumented' \
  -- run_chunk 1/4 --changed

assert_red "a chunk with files but no report is red" \
  --contains 'chunk 2/4 — @crm/web: 1 of 2 changed file(s)' \
  --contains 'Stryker produced no report for @crm/web' \
  -- run_chunk 2/4 --changed

STUB=survivor
assert_red "a chunk lists its own survivor and its mutant count" \
  --contains 'chunk 4/4: 1 file(s), 1 changed line(s)' \
  --contains 'mutate app/routes/b.tsx:1-1' \
  --contains '1 mutant(s) in' \
  --contains 'file=apps/web/app/routes/b.tsx,line=1::mutant SURVIVED' \
  --not-contains 'app/lib/a.ts' \
  -- run_chunk 4/4 --changed
STUB=

plan_output() {
  : >"$ROOT/out"
  run_chunk "$1" --changed --plan-only && cat "$ROOT/out"
}
assert_green "--plan-only: an empty chunk writes empty=true" \
  --contains 'empty=true' -- plan_output 1/4
assert_green "--plan-only: a chunk with files writes empty=false and does not start Stryker" \
  --contains 'empty=false' --not-contains 'Instrumented' --not-contains 'budget ' -- plan_output 2/4
PKG=@crm/wbe
assert_red "--plan-only: an unknown package is refused, never planned as an empty chunk" \
  --contains 'unknown package(s): @crm/wbe' --not-contains 'plan only' -- plan_output 1/4
PKG=

for bad in 0/4 5/4 x 1; do
  assert_red "a malformed MUTATION_CHUNK='$bad' fails the gate" \
    --contains "MUTATION_CHUNK must be k/N" -- run_chunk "$bad" --changed
done
assert_red "MUTATION_CHUNK with --full fails the gate" \
  --contains 'work with --changed only' -- run_chunk 1/4 --full

# ── ci.yml wiring ─────────────────────────────────────────────────────────────

CI="$REPO_ROOT/.github/workflows/ci.yml"

# $1 = workflow file. Red unless the web legs are exactly 1/N..N/N, with unique slugs.
check_chunks() {
  node -e "
const text = require('fs').readFileSync(process.argv[1], 'utf8')
const legs = [...text.matchAll(/^ +- \{ name: '@crm\/web', slug: '([^']+)', chunk: '(\d+)\/(\d+)'/gm)]
const got = legs.map((m) => m[2] + '/' + m[3]).join(' ')
const want = legs.map((_, i) => i + 1 + '/' + legs.length).join(' ')
const slugs = new Set(legs.map((m) => m[1]))
console.log('web chunks: ' + got)
process.exit(legs.length > 1 && got === want && slugs.size === legs.length ? 0 : 1)" "$1"
}
assert_green "ci.yml has every web chunk 1/N..N/N" --contains 'web chunks: 1/13 2/13 3/13 4/13 5/13 6/13 7/13 8/13 9/13 10/13 11/13 12/13 13/13' -- check_chunks "$CI"
assert_green "ci.yml: the web initial-run limit reaches the chunks only" \
  --contains '${{ matrix.package.chunk && matrix.web_dry_run_minutes || ' \
  -- grep 'MUTATION_DRY_RUN_TIMEOUT_MINUTES:' "$CI"
grep -v "chunk: '3/13'" "$CI" >"$ROOT/missing.yml"
assert_red "a missing web chunk is caught" --contains 'web chunks: 1/13 2/13 4/13 5/13 6/13 7/13 8/13 9/13 10/13 11/13 12/13 13/13' -- check_chunks "$ROOT/missing.yml"

# The run script of the `Plan this chunk` step, outside a PR: says why, and marks the chunk empty.
awk '/^      - name: Plan this chunk$/{step=1} step && /^        run: \|/{run=1; next} run && !/^          /{exit} run{print substr($0, 11)}' \
  "$CI" >"$ROOT/plan.sh"
plan_on_push() {
  : >"$ROOT/out"
  EVENT=push MUTATION_CHUNK=2/4 GITHUB_OUTPUT="$ROOT/out" bash "$ROOT/plan.sh" && cat "$ROOT/out"
}
assert_green "a web chunk outside a PR says it mutates nothing and writes empty=true" \
  --contains 'Web chunk 2/4: event=push has no PR diff' --contains 'empty=true' -- plan_on_push

# $1 = workflow file. Checks the nine setup steps listed below; add a new setup step to the list.
# The Node setup of the web chunks runs before the plan, so it carries `gate` only.
check_setup_steps() {
  node -e "
const text = require('fs').readFileSync(process.argv[1], 'utf8')
const job = text.slice(text.indexOf('\n  mutation:\n'), text.indexOf('\n  mutation_summary:\n'))
const steps = job.split(/^      - /m).slice(1)
const GATE = \"steps.scope.outputs.gate == 'true'\"
const BOTH = GATE + \" && steps.plan.outputs.empty != 'true'\"
const setup = {
  'Node setup of the web chunks': ['uses: actions/setup-node@', GATE + ' && matrix.package.chunk'],
  'pnpm setup': ['uses: pnpm/action-setup@', BOTH],
  'Node with the pnpm cache': [\"cache: 'pnpm'\", BOTH],
  '.turbo cache': ['path: .turbo', BOTH],
  'Typst cache': ['id: typst-cache', BOTH],
  'Typst install': ['install-typst-from-dockerfile.sh', BOTH + \" && steps.typst-cache.outputs.cache-hit != 'true'\"],
  'Typst PATH': ['name: Add Typst to PATH', BOTH],
  'pnpm install': ['run: pnpm install --frozen-lockfile', BOTH],
  'pnpm build': ['run: pnpm build', BOTH],
}
let bad = 0
for (const [name, [mark, want]] of Object.entries(setup)) {
  const step = steps.find((t) => t.includes(mark))
  const got = step && (/^(?: {8})?if: (.*)\$/m.exec(step) || [])[1]
  if (got !== want) { bad++; console.log('BAD ' + name + ': if: ' + got) }
}
console.log(Object.keys(setup).length - bad + ' of ' + Object.keys(setup).length + ' setup steps guarded')
process.exit(bad ? 1 : 0)" "$1"
}
assert_green "the nine setup steps of the mutation job keep their skip conditions" \
  --contains '9 of 9 setup steps guarded' -- check_setup_steps "$CI"

# The run script of `Mutation Gate`, executed with each result a matrix can have.
awk '/^  mutation_summary:/{job=1} job && /^        run: \|/{run=1; next} run && !/^          /{exit} run{print substr($0, 11)}' \
  "$CI" >"$ROOT/summary.sh"
assert_green "the Mutation Gate summary is green on success" \
  --contains 'passed' -- env MUTATION_RESULT=success bash "$ROOT/summary.sh"
for result in failure cancelled skipped ''; do
  assert_red "the Mutation Gate summary is red on result '$result'" \
    --contains 'Mutation gate package(s) failed' -- env MUTATION_RESULT="$result" bash "$ROOT/summary.sh"
done
# The summary does not run when the matrix is `skipped`, and GitHub counts a skipped required
# check as passed. A job with no `if:` and no `needs:` cannot be skipped.
awk '/^  mutation:$/{job=1; next} job && /^  [a-z]/{exit} job' "$CI" >"$ROOT/mutation-job.txt"
assert_green "the mutation job can never be skipped (no job-level if: or needs:)" \
  --contains '    strategy:' --not-contains '    if:' --not-contains '    needs:' \
  -- grep -E '^    [a-z-]+:' "$ROOT/mutation-job.txt"

guard_test_summary "test-mutation-gate-chunks.sh"
