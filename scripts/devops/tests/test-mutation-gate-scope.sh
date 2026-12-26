#!/usr/bin/env bash
# test-mutation-gate-scope.sh — the two ways mutation-gate.mjs could look at
# nothing and exit 0: a wrong diff base after `origin/main` was merged into the
# branch (backlog 73) and an unknown name in MUTATION_PACKAGES (backlog 579).
# Plus the @crm/api `__test-helpers__` exclusion and the guard that keeps product code out of it.
set -u
SELF_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$SELF_DIR/lib/harness.sh"

GUARD="$GUARD_DIR/mutation-gate.mjs"

WS="$(guard_test_workspace)"
trap 'rm -rf "$WS"' EXIT

echo "== test-mutation-gate-scope.sh =="
echo

# A throwaway repository holding a copy of the gate: main moved on after the branch
# started, and the branch then merged main. HEAD is that merge commit.
REPO="$WS/repo"
mkdir -p "$REPO/scripts/devops/lib"
cp "$GUARD" "$REPO/scripts/devops/"
cp "$GUARD_DIR/lib/mutation-classify.mjs" "$GUARD_DIR/lib/ensure-node.sh" "$REPO/scripts/devops/lib/"
cp "$GUARD_DIR/../../.nvmrc" "$GUARD_DIR/../../package.json" "$REPO/"
g() { git -C "$REPO" -c user.name=guard -c user.email=guard@example.invalid "$@"; }
g init -q -b main
g commit -q --allow-empty -m base
g checkout -q -b task
g commit -q --allow-empty -m task-work
TASK_TIP="$(g rev-parse HEAD)"
g checkout -q main
g commit -q --allow-empty -m main-moved
MAIN_TIP="$(g rev-parse HEAD)"
g checkout -q task
g merge -q --no-ff -m merge-main main

PRINT_BASE="
import { resolveBase } from '$REPO/scripts/devops/mutation-gate.mjs'
console.log('BASE ' + resolveBase().sha)"

assert_green "a local merge of main into the branch keeps the base on main, not on the pre-merge tip" \
  --contains "BASE $MAIN_TIP" \
  --not-contains "$TASK_TIP" \
  -- env -u GITHUB_EVENT_NAME -u MUTATION_BASE_SHA MUTATION_BASE_REF=main \
  node --input-type=module -e "$PRINT_BASE"

assert_green "the same merge commit on a push event does not take HEAD^1 either" \
  --contains "BASE $MAIN_TIP" \
  -- env -u MUTATION_BASE_SHA GITHUB_EVENT_NAME=push MUTATION_BASE_REF=main \
  node --input-type=module -e "$PRINT_BASE"

# On pull_request the first parent of the merge ref is the base branch. The ref is
# unresolvable here on purpose: a fetch-depth 2 checkout has no origin/main.
assert_green "on a pull_request event the base is the first parent of the merge ref" \
  --contains "BASE $TASK_TIP" \
  -- env -u MUTATION_BASE_SHA GITHUB_EVENT_NAME=pull_request MUTATION_BASE_REF=no-such-ref \
  node --input-type=module -e "$PRINT_BASE"

assert_red "no resolvable base is refused, never read as an empty diff" \
  --contains "cannot resolve a diff base" \
  -- env -u GITHUB_EVENT_NAME -u MUTATION_BASE_SHA MUTATION_BASE_REF=no-such-ref \
  node --input-type=module -e "$PRINT_BASE"

# git writes a non-ASCII path as "b/caf\303\251.ts" by default; no package matches that text.
mkdir -p "$REPO/packages/shared/src"
echo 'export const x = 1' >"$REPO/packages/shared/src/café.ts"
g add packages/shared/src/café.ts
assert_green "a changed file with a non-ASCII name keeps its path" \
  --contains 'FILES ["packages/shared/src/café.ts"]' \
  -- node --input-type=module -e "
import { changedRanges } from '$REPO/scripts/devops/mutation-gate.mjs'
console.log('FILES ' + JSON.stringify([...changedRanges('$MAIN_TIP').keys()]))"

# Backlog 261 for @crm/api: a `__test-helpers__` file is not mutated, a product file beside it is.
# Both cases run the gate itself. The throwaway repository has no Stryker, so a non-empty plan
# ends at "StrykerJS is not installed" and an empty one ends before that check.
FIN="apps/api/src/finance"
mkdir -p "$REPO/$FIN/__test-helpers__"
echo 'export const double = (n: number) => n * 2' >"$REPO/$FIN/__test-helpers__/stub.ts"
g add "$FIN/__test-helpers__/stub.ts"
assert_green "a changed __test-helpers__ file in @crm/api gives nothing to mutate" \
  --contains "skipping $FIN/__test-helpers__/stub.ts (excluded from mutation" \
  --contains "no mutable source lines changed" \
  -- env -u GITHUB_EVENT_NAME -u MUTATION_BASE_SHA MUTATION_BASE_REF=main MUTATION_PACKAGES=@crm/api \
  node "$REPO/scripts/devops/mutation-gate.mjs" --changed

echo 'export const triple = (n: number) => n * 3' >"$REPO/$FIN/product.ts"
g add "$FIN/product.ts"
assert_red "a product file beside that folder is still planned for mutation" \
  --contains "skipping $FIN/__test-helpers__/stub.ts (excluded from mutation" \
  --not-contains "skipping $FIN/product.ts" \
  --contains "StrykerJS is not installed" \
  -- env -u GITHUB_EVENT_NAME -u MUTATION_BASE_SHA MUTATION_BASE_REF=main MUTATION_PACKAGES=@crm/api \
  node "$REPO/scripts/devops/mutation-gate.mjs" --changed

# The guard on that exclusion: product code that imports from `__test-helpers__` would ship
# without being mutated. A mention in a comment is not an import.
HELPER_IMPORTS="
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
const root = process.argv[1]
const files = execFileSync('git', ['-C', root, 'ls-files', '-z', '--', 'apps/api/src'], { encoding: 'utf8' })
  .split('\0')
  .filter((f) => /\.[cm]?tsx?$/.test(f) && !/\.(spec|test)\.[cm]?tsx?$/.test(f))
  .filter((f) => !/\/(__test-helpers__|__fixtures__)\/|^apps\/api\/src\/test\//.test(f))
const imports = /\b(?:from|import|require)\s*\(?\s*['\"][^'\"\n]*__test-helpers__/
const bad = files.filter((f) => imports.test(readFileSync(root + '/' + f, 'utf8')))
console.log('SCANNED ' + (files.length > 0 ? 'some' : 'none'))
for (const f of bad) console.log('PRODUCT-IMPORTS-TEST-HELPER ' + f)
process.exit(files.length > 0 && bad.length === 0 ? 0 : 1)"

assert_green "no product file under apps/api/src imports from a __test-helpers__ folder" \
  --contains "SCANNED some" \
  -- node --input-type=module -e "$HELPER_IMPORTS" "$GUARD_DIR/../.."

for line in \
  "import { double } from './__test-helpers__/stub'" \
  "export * from './__test-helpers__/stub'" \
  "import './__test-helpers__/stub'" \
  "export const load = () => import('./__test-helpers__/stub')"; do
  echo "$line" >"$REPO/$FIN/product.ts"
  assert_red "a product file with \"$line\" is refused" \
    --contains "PRODUCT-IMPORTS-TEST-HELPER $FIN/product.ts" \
    -- node --input-type=module -e "$HELPER_IMPORTS" "$REPO"
done

for names in web '@crm/shared,@crm/wbe'; do
  assert_red "MUTATION_PACKAGES=$names is refused and the known packages are listed" \
    --contains "unknown package(s): ${names##*,}." \
    --contains "@crm/shared, @crm/inference, @crm/api, @crm/web" \
    -- env MUTATION_PACKAGES="$names" node "$GUARD" --changed
done

# The unknown package ends the run right after the budget is printed.
for run in 'changed 7200' 'full 14400'; do
  assert_red "the default budget of --${run% *} is ${run#* }s (backlog 184)" \
    --contains "budget ${run#* }s" \
    -- env -u MUTATION_BUDGET_SECONDS MUTATION_PACKAGES=none node "$GUARD" "--${run% *}"
done

guard_test_summary "test-mutation-gate-scope.sh"
