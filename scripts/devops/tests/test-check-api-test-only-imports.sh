#!/usr/bin/env bash
# test-check-api-test-only-imports.sh — product code of the API may not import a file that is
# written for tests and that the mutation gate mostly leaves out.
set -u
SELF_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$SELF_DIR/lib/harness.sh"

GUARD="$GUARD_DIR/check-api-test-only-imports.mjs"

echo "== test-check-api-test-only-imports.sh =="
echo

REPO="$(guard_test_workspace)"
trap 'rm -rf "$REPO"' EXIT
g() { git -C "$REPO" "$@"; }
g init -q
FIN="apps/api/src/finance"
mkdir -p "$REPO/$FIN"
touch "$REPO/$FIN/product.ts"
g add "$FIN/product.ts"

assert_green "no product file under apps/api/src imports from a test-only folder" \
  --contains "SCANNED some" \
  -- node "$GUARD"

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
  "export const x = module.require($STUB)" \
  "export const x = module['require']($STUB)" \
  "export const x = require.main.require($STUB)" \
  "const m = module; export const x = m.require($STUB)" \
  "import { double } from // note$NL  $STUB" \
  "export type Double = import($STUB).Double" \
  "export const accept = '*/*;q=0.8, /*'; export const load = () => import($STUB) /* */"; do
  echo "$line" >"$REPO/$FIN/product.ts"
  assert_red "a product file with \"$line\" is refused" \
    --contains "PRODUCT-IMPORTS-TEST-HELPER $FIN/product.ts" \
    -- node "$GUARD" "$REPO"
done

for line in \
  "export const load = (n: string) => import(n)" \
  'export const load = (n: string) => import(`./__test-helpers__/${n}`)' \
  "export const load = () => import('./__test-' + 'helpers__/stub')" \
  "export const load = (n: string) => require(n)" \
  "const r = require; export const x = r($STUB)" \
  "export const load = (n: string) => (module as any).require(n)" \
  "export const load = (n: string) => require.main!.require(n)" \
  "const r = module.require; export const x = r($STUB)" \
  "const { require: r } = module; export const x = r($STUB)" \
  "const { 'require': r } = module; export const x = r($STUB)" \
  "let r; ({ require: r } = module); export const x = r($STUB)" \
  "const q = module; const r = q.require; export const x = r($STUB)" \
  "const q = module; const { require: r } = q; export const x = r($STUB)" \
  "const q = require.main!; const r = q.require; export const x = r($STUB)" \
  "const q = { module }; const r = q.module.require; export const x = r($STUB)" \
  "const r = module['req' + 'uire']; export const x = r($STUB)" \
  "export { module }" \
  "export const f = (module: string) => log(module)" \
  "const q = module || 1; export const x = q.require($STUB)" \
  "const q = 1 && module; export const x = q.require($STUB)" \
  "const q = x ? module : 1; export const y = q.require($STUB)" \
  "if (use(module)) process.exit(0)" \
  "export { createRequire as c } from 'node:module'" \
  "const o = { require }; export const x = o.require(\`./\${n}\`)" \
  "export { require }" \
  "import M from 'node:module'; const r = M['createRequire'](__filename)" \
  "import { createRequire } from 'node:module'; const require = createRequire(__dirname + '/__test-helpers__/')" \
  "import { createRequire } from 'node:module'; const require = createRequire()" \
  "import { createRequire } from 'node:module'; const r = createRequire(__filename)" \
  "import { createRequire as c } from 'node:module'; const require = c(__filename)"; do
  echo "$line" >"$REPO/$FIN/product.ts"
  assert_red "a product file with \"$line\" is refused: the path cannot be read" \
    --contains "COMPUTED-IMPORT $FIN/product.ts" \
    -- node "$GUARD" "$REPO"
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
  "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url); require('pg')" \
  "const { createRequire } = require('node:module'); const require = createRequire(__filename)" \
  "export const run = (s: { require(d: string): void }, d: string) => s.require(d)" \
  "export const f = ({ require: needed }: { require: boolean }) => needed" \
  "export const o = { require: true }" \
  "export class Rows { require(name: string) { return name } }" \
  "export enum Ssl { require = 'require' }" \
  "const x = 1; export { x as require }" \
  "export { require } from './own'" \
  "export { require as need } from './own'" \
  "import { require as need } from './own'" \
  "import { module as part } from './own'; export const x = part.module" \
  "export const f = ({ module: part }: { module: string }) => part" \
  "module.exports = { a: 1 }" \
  "export const name = module.filename; if ((module) !== require.main) process.exit(0)" \
  "export type Load = typeof require" \
  "export const isCjs = typeof require !== 'undefined'" \
  "delete require.cache[__filename]" \
  "if (typeof module !== 'undefined') process.exit(0)" \
  "if (module) process.exit(0)" \
  "if (require.main && require.main.filename === __filename) process.exit(0)" \
  "if (process.argv[2] && (module || require.main)) process.exit(0)" \
  "export const isMain = !(require.main as unknown)" \
  "export const name = require.main ? 'run' : 'loaded'" \
  "if (require.main === module) process.exit(0)"; do
  echo "$line" >"$REPO/$FIN/product.ts"
  assert_green "a product file with \"$line\" passes" \
    --contains "SCANNED some" \
    -- node "$GUARD" "$REPO"
done

for ext in cjs mjs; do
  echo "require($STUB)" >"$REPO/$FIN/product.$ext"
  g add "$FIN/product.$ext"
  assert_red "a .$ext product file is read too" \
    --contains "PRODUCT-IMPORTS-TEST-HELPER $FIN/product.$ext" \
    -- node "$GUARD" "$REPO"
  g rm -q --cached "$FIN/product.$ext"
done

g rm -qf --cached "$FIN/product.ts"
assert_red "a tree without product files is refused, never read as clean" \
  --contains "SCANNED none" \
  -- node "$GUARD" "$REPO"

guard_test_summary "test-check-api-test-only-imports.sh"
