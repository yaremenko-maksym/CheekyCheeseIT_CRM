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
PRINT_FILES="
import { changedRanges } from '$REPO/scripts/devops/mutation-gate.mjs'
console.log('FILES ' + JSON.stringify([...changedRanges('$MAIN_TIP').keys()]))"
assert_green "a changed file with a non-ASCII name keeps its path" \
  --contains 'FILES ["packages/shared/src/café.ts"]' \
  -- node --input-type=module -e "$PRINT_FILES"

g config diff.mnemonicPrefix true
assert_green "a user's diff.mnemonicPrefix does not change the path" \
  --contains 'FILES ["packages/shared/src/café.ts"]' \
  -- node --input-type=module -e "$PRINT_FILES"
g config --unset diff.mnemonicPrefix

# git quotes these three even with core.quotePath off. The gate stops instead of skipping the file.
for char in $'\t' '"' '\'; do
  odd="packages/shared/src/odd${char}name.ts"
  echo 'export const y = 1' >"$REPO/$odd"
  g add "$odd"
  assert_red "a changed source file whose name holds $(printf '%q' "$char") stops the gate" \
    --contains "Rename the file" \
    -- node --input-type=module -e "$PRINT_FILES"
  g rm -q --cached "$odd"
  rm "$REPO/$odd"
done
echo note >"$REPO/packages/shared/src/odd\"note.md"
g add "packages/shared/src/odd\"note.md"
assert_green "such a name on a file that is never mutated does not stop the gate" \
  --contains 'packages/shared/src/café.ts' \
  -- node --input-type=module -e "$PRINT_FILES"

# The nightly rotation reads `git ls-files`, which quotes the same names.
odd="packages/shared/src/odd\"name.ts"
echo 'export const y = 1' >"$REPO/$odd"
g add "$odd"
assert_red "the nightly rotation stops on such a name too" \
  --contains "Rename the file" \
  -- env MUTATION_ROTATION=1/2 MUTATION_PACKAGES=@crm/shared \
  node "$REPO/scripts/devops/mutation-gate.mjs" --full
g mv "$odd" "packages/shared/src/odd\"name.spec.ts"
assert_green "such a name on a spec file does not stop the gate" \
  --contains 'packages/shared/src/café.ts' \
  -- node --input-type=module -e "$PRINT_FILES"
assert_red "nor the rotation, which goes on to the next package" \
  --contains "enumerated 0 files for @crm/inference" \
  --not-contains "Rename the file" \
  -- env MUTATION_ROTATION=1/2 MUTATION_PACKAGES=@crm/shared \
  node "$REPO/scripts/devops/mutation-gate.mjs" --full
g rm -q --cached "packages/shared/src/odd\"name.spec.ts"
rm "$REPO/packages/shared/src/odd\"name.spec.ts"

# Three ways to make git leave out the hunks of a changed source file.
PRINT_RANGES="
import { changedRanges } from '$REPO/scripts/devops/mutation-gate.mjs'
console.log('RANGES ' + JSON.stringify(Object.fromEntries(changedRanges('$MAIN_TIP'))))"
HID="packages/shared/src/hidden.ts"
printf 'export const nul = "\0"\n' >"$REPO/$HID"
g add "$HID"
assert_green "a source file with a NUL byte is still planned" \
  --contains "\"$HID\":[[1,1]]" -- node --input-type=module -e "$PRINT_RANGES"
echo 'export const z = 1' >"$REPO/$HID"
g add "$HID"
mkdir -p "$REPO/.git/info"
echo '*.ts -diff' >"$REPO/.git/info/attributes"
assert_green "a -diff attribute does not hide a source file" \
  --contains "\"$HID\":[[1,1]]" -- node --input-type=module -e "$PRINT_RANGES"
echo '*.ts diff=same' >"$REPO/.git/info/attributes"
g config diff.same.textconv true
assert_green "a user's textconv does not hide a source file" \
  --contains "\"$HID\":[[1,1]]" -- node --input-type=module -e "$PRINT_RANGES"
g config --unset diff.same.textconv
rm "$REPO/.git/info/attributes"

# The next cases need a base that already holds the file.
BASE_RANGES="
import { changedRanges } from '$REPO/scripts/devops/mutation-gate.mjs'
console.log('RANGES ' + JSON.stringify(Object.fromEntries(changedRanges('HEAD'))))"
API="apps/api/src/finance"
printf '%s\n' 'export const q = `' '-- old' '`' 'export const a = 1' 'export const b = 2' >"$REPO/$HID"
mkdir -p "$REPO/$API/__test-helpers__"
printf 'export const one = 1\nexport const two = 2\nexport const three = 3\n' \
  >"$REPO/$API/__test-helpers__/moved.ts"
printf 'export const four = 4\nexport const five = 5\nexport const six = 6\n' >"$REPO/$API/kept.ts"
g add "$HID" "$API"
g commit -qm "sources to change"
printf '%s\n' 'export const q = `' '++ new' '`' 'export const a = 1' 'export const b = 3' >"$REPO/$HID"
assert_green "a changed line that looks like a file header does not take the rest of the file" \
  --contains "RANGES {\"$HID\":[[2,2],[5,5]]}" -- node --input-type=module -e "$BASE_RANGES"
g checkout -q -- "$HID"

g mv "$API/__test-helpers__/moved.ts" "$API/moved.ts"
assert_green "a file moved out of a folder that is never mutated is planned whole" \
  --contains "RANGES {\"$API/moved.ts\":[[1,3]]}" \
  -- node --input-type=module -e "$BASE_RANGES"
g mv "$API/moved.ts" "$API/__test-helpers__/moved.ts"
g mv "$API/kept.ts" "$API/renamed.ts"
for renames in true false copies; do
  g config diff.renames "$renames"
  assert_green "a plain move of a mutated file plans nothing (diff.renames=$renames)" \
    --contains 'RANGES {}' -- node --input-type=module -e "$BASE_RANGES"
done
g config --unset diff.renames
# Back to the state before that commit, without the files made for it.
g reset -q --soft HEAD~1
g rm -rqf --cached "$HID" "$API"
rm -r "${REPO:?}/$HID" "$REPO/$API"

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

# The guard on that exclusion: product code may not import what is never mutated.
IMPORTS="$GUARD_DIR/check-api-test-only-imports.mjs"
assert_green "no product file under apps/api/src imports from a test-only folder" \
  --contains "SCANNED some" \
  -- node "$IMPORTS"

NL=$'\n'
STUB="'./__test-helpers__/stub'"
for line in \
  "import { double } from $STUB" \
  "export * from $STUB" \
  "import $STUB" \
  "export const load = () => import($STUB)" \
  "import { double } from './__fixtures__/stub'" \
  "import { double } from './__ats__/stub'" \
  "import { double } from '../test/stub'" \
  "import { double } from '../test'" \
  "import { double } from '../test/assert-not-live-db.spec'" \
  "import { double } from './product.spec'" \
  "import { all } from '../job-sourcing/providers/manifest-all'" \
  "export const load = () => require.resolve($STUB)" \
  "export const load = () => require?.($STUB)" \
  "import { double } from // note$NL  $STUB" \
  "export type Double = import($STUB).Double" \
  "export const accept = '*/*;q=0.8, /*'; export const load = () => import($STUB) /* */"; do
  echo "$line" >"$REPO/$FIN/product.ts"
  assert_red "a product file with \"$line\" is refused" \
    --contains "PRODUCT-IMPORTS-TEST-HELPER $FIN/product.ts" \
    -- node "$IMPORTS" "$REPO"
done

for line in \
  "export const load = (n: string) => import(n)" \
  'export const load = (n: string) => import(`./__test-helpers__/${n}`)' \
  "export const load = () => import('./__test-' + 'helpers__/stub')" \
  "export const load = (n: string) => require(n)" \
  "const r = require; export const x = r($STUB)" \
  "import { createRequire } from 'node:module'; const r = createRequire(__filename)" \
  "import { createRequire as c } from 'node:module'; const require = c(__filename)"; do
  echo "$line" >"$REPO/$FIN/product.ts"
  assert_red "a product file with \"$line\" is refused: the path cannot be read" \
    --contains "COMPUTED-IMPORT $FIN/product.ts" \
    -- node "$IMPORTS" "$REPO"
done

for line in \
  "import { assertNotLiveDb } from '../test/assert-not-live-db'" \
  "export const load = () => import('./testing/stub')" \
  "// import(name) of a file in $STUB is refused" \
  "export const x = 1 // see import(x) and require($STUB)" \
  "export const text = 'Failed to import (status 500)'" \
  "export const run = (s: { import(d: string): void }, d: string) => s.import(d)" \
  "export class Rows { import(name: string) { return name } }" \
  "import { createRequire } from 'node:module'; const require = createRequire(__filename); require('pg')" \
  "if (require.main === module) process.exit(0)"; do
  echo "$line" >"$REPO/$FIN/product.ts"
  assert_green "a product file with \"$line\" passes" \
    --contains "SCANNED some" \
    -- node "$IMPORTS" "$REPO"
done

for ext in cjs mjs; do
  echo "require($STUB)" >"$REPO/$FIN/product.$ext"
  g add "$FIN/product.$ext"
  assert_red "a .$ext product file is read too" \
    --contains "PRODUCT-IMPORTS-TEST-HELPER $FIN/product.$ext" \
    -- node "$IMPORTS" "$REPO"
  g rm -q --cached "$FIN/product.$ext"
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
