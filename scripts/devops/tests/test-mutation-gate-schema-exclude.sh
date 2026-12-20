#!/usr/bin/env bash
# test-mutation-gate-schema-exclude.sh — pins the owner decision of 2026-10-13:
# declarative Drizzle schema definitions (apps/api/src/database/schema/** and the
# schema.ts barrel) are never mutated by scripts/devops/mutation-gate.mjs, in
# BOTH --changed (isExcludedFromMutation, used by planChanged) and --full
# (planFull's `!`-negated globs) — and NOTHING ELSE is swept up with them.
#
# Case (a): schema files are excluded. Case (b): non-schema apps/api logic files,
# including ones whose names merely resemble schema, are STILL mutated — the
# guard against over-exclusion (this must never become the rejected `ignoreStatic`).
# Pure-function checks via exported helpers; no Stryker run, same style as
# test-mutation-gate-reporting.sh. Each snippet exits 0 when the assertion holds.
set -u
SELF_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$SELF_DIR/lib/harness.sh"

GUARD="$GUARD_DIR/mutation-gate.mjs"

echo "== test-mutation-gate-schema-exclude.sh =="
echo

assert_green "(a) --changed: files under database/schema/** and the schema.ts barrel are NOT mutated" \
  --contains 'EXCLUDED=3' \
  -- node --input-type=module -e "
import { PACKAGES, isExcludedFromMutation } from '$GUARD'
const api = PACKAGES.find((p) => p.name === '@crm/api')
const files = ['src/database/schema/users.ts', 'src/database/schema/finance/transactions.ts', 'src/database/schema.ts']
const n = files.filter((f) => isExcludedFromMutation(api, f)).length
console.log('EXCLUDED=' + n)
process.exit(n === files.length ? 0 : 1)"

assert_green "(a) --full: planFull() negates the schema dir and barrel for @crm/api" \
  --contains 'FULL_OK' \
  -- node --input-type=module -e "
import { planFull } from '$GUARD'
const api = planFull().plan.find((e) => e.pkg.name === '@crm/api')
const ok = api.patterns.includes('!src/database/schema/**') && api.patterns.includes('!src/database/schema.ts')
console.log(ok ? 'FULL_OK' : 'FULL_MISSING')
process.exit(ok ? 0 : 1)"

assert_green "(b) non-schema apps/api logic files are STILL mutated (no over-exclusion)" \
  --contains 'MUTATED=5' \
  -- node --input-type=module -e "
import { PACKAGES, isExcludedFromMutation } from '$GUARD'
const api = PACKAGES.find((p) => p.name === '@crm/api')
const files = [
  'src/finance/finance.service.ts',
  'src/auth/auth.controller.ts',
  'src/database/database.service.ts',
  'src/database/schema-helpers.ts',
  'src/common/schema/validation.ts',
]
const n = files.filter((f) => !isExcludedFromMutation(api, f)).length
console.log('MUTATED=' + n)
process.exit(n === files.length ? 0 : 1)"

assert_green "(b) exclusion is api-only: @crm/shared and @crm/web still mutate a database/schema path" \
  --contains 'OTHERS_MUTATED' \
  -- node --input-type=module -e "
import { PACKAGES, isExcludedFromMutation } from '$GUARD'
const bad = PACKAGES.filter((p) => p.name !== '@crm/api').filter((p) => isExcludedFromMutation(p, 'src/database/schema/x.ts'))
console.log(bad.length === 0 ? 'OTHERS_MUTATED' : 'LEAK')
process.exit(bad.length === 0 ? 0 : 1)"

# Backlog 238: src/test/** stays excluded wholesale, EXCEPT one narrow, named re-include for the
# live-db guard — in BOTH the --changed filter and the --full pattern list. Neighbours stay out.
assert_green "(c) --changed: assert-not-live-db.ts is mutated; other src/test/** files stay excluded (backlog 238)" \
  --contains 'REINCLUDE_OK' \
  -- node --input-type=module -e "
import { PACKAGES, isExcludedFromMutation } from '$GUARD'
const api = PACKAGES.find((p) => p.name === '@crm/api')
const ok = !isExcludedFromMutation(api, 'src/test/assert-not-live-db.ts') &&
  isExcludedFromMutation(api, 'src/test/build-lock.ts') &&
  isExcludedFromMutation(api, 'src/test/fake-collection-context.ts') &&
  isExcludedFromMutation(api, 'src/test/sub/assert-not-live-db.ts') &&
  isExcludedFromMutation(api, 'src/test/assert-not-live-db.spec.ts')
console.log(ok ? 'REINCLUDE_OK' : 'REINCLUDE_BROKEN')
process.exit(ok ? 0 : 1)"

assert_green "(c) --full: planFull() re-adds assert-not-live-db.ts AFTER the src/test/** negation" \
  --contains 'FULL_REINCLUDE_OK' \
  -- node --input-type=module -e "
import { planFull } from '$GUARD'
const p = planFull().plan.find((e) => e.pkg.name === '@crm/api').patterns
const neg = p.indexOf('!src/test/**')
const add = p.indexOf('src/test/assert-not-live-db.ts')
const ok = neg >= 0 && add > neg
console.log(ok ? 'FULL_REINCLUDE_OK' : 'FULL_REINCLUDE_MISSING')
process.exit(ok ? 0 : 1)"

assert_green "(c) the re-include is api-only (no other package carries one)" \
  --contains 'API_ONLY' \
  -- node --input-type=module -e "
import { PACKAGES } from '$GUARD'
const withIt = PACKAGES.filter((p) => (p.reinclude ?? []).length > 0).map((p) => p.name)
const ok = withIt.length === 1 && withIt[0] === '@crm/api'
console.log(ok ? 'API_ONLY' : 'LEAK ' + withIt)
process.exit(ok ? 0 : 1)"

# Backlog 261: test data in `__fixtures__` is not mutated; the files beside it still are.
assert_green "(d) @crm/shared: __fixtures__ is excluded in --changed and --full, its neighbours are not" \
  --contains 'FIXTURES_OK' \
  -- node --input-type=module -e "
import { PACKAGES, isExcludedFromMutation, planFull } from '$GUARD'
const shared = PACKAGES.find((p) => p.name === '@crm/shared')
const full = planFull().plan.find((e) => e.pkg.name === '@crm/shared').patterns
const ok = isExcludedFromMutation(shared, 'src/__fixtures__/external-url-corpus.ts') &&
  full.includes('!src/**/__fixtures__/**') &&
  !isExcludedFromMutation(shared, 'src/schemas/job-sourcing/fields.ts')
console.log(ok ? 'FIXTURES_OK' : 'FIXTURES_MUTATED')
process.exit(ok ? 0 : 1)"

guard_test_summary "test-mutation-gate-schema-exclude.sh"
