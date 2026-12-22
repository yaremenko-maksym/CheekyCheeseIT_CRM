#!/usr/bin/env node
// Mock-contract ratchet (task-e2e-mock-contract E2). Counts, per file, the JSON mocks in apps/e2e
// that nothing checks against the API contract: `jsonOk(...)` calls and `.fulfill(...)` calls whose
// arguments carry JSON. A validated mock goes through `jsonValid(route, schema, body)` from
// tests/fixtures/route-helpers.ts and is not counted. The pinned counts only go down:
//   - a file above its pin (a new raw mock) fails;
//   - a file below its pin fails too, until the lower pin is committed (`--update`).
// Runs inside `pnpm --filter @crm/e2e lint` (CI job "Typecheck·Lint·Unit"); no browser.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const E2E_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const BASELINE = path.join(E2E_ROOT, 'scripts/mock-contract-baseline.json')
const SCAN_DIRS = ['tests', 'fixtures']
// The helper module defines jsonOk / jsonValid; its own fulfill is not a mock.
const EXCLUDED = new Set(['tests/fixtures/route-helpers.ts'])
const UPDATE_CMD = 'node apps/e2e/scripts/check-mock-contract.mjs --update'

/** Number of raw JSON mocks in one source text. */
export function countRawMocks(src) {
  let n = (src.match(/(?<!function )\bjsonOk\(/g) ?? []).length
  const re = /\.fulfill\(/g
  for (let m = re.exec(src); m; m = re.exec(src)) {
    let depth = 1
    let i = m.index + m[0].length
    while (i < src.length && depth > 0) {
      if (src[i] === '(') depth++
      else if (src[i] === ')') depth--
      i++
    }
    if (/json/i.test(src.slice(m.index, i))) n++
  }
  return n
}

function selfTest() {
  const cases = [
    ['jsonOk(r, {})', 1],
    ['export function jsonOk(route: Route) {}', 0],
    ['jsonValid(r, schema, {})', 0],
    ["route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(x) })", 1],
    ['route.fulfill({ json: { a: f(1) } })', 1],
    ["route.fulfill({ status: 204, body: '' })", 0],
    ["route.fulfill({ status: 200, contentType: 'application/pdf', body: buf })", 0],
  ]
  for (const [src, want] of cases) {
    const got = countRawMocks(src)
    if (got !== want) {
      console.error(`::error::mock-contract ratchet self-test: ${src} counted ${got}, want ${want}`)
      process.exit(2)
    }
  }
}

function listFiles(dir) {
  return readdirSync(path.join(E2E_ROOT, dir), { withFileTypes: true }).flatMap((e) => {
    const rel = `${dir}/${e.name}`
    if (e.isDirectory()) return listFiles(rel)
    return e.name.endsWith('.ts') && !EXCLUDED.has(rel) ? [rel] : []
  })
}

selfTest()
const files = SCAN_DIRS.flatMap(listFiles)
if (files.length === 0) {
  console.error(`::error::mock-contract ratchet cannot look: no .ts files under ${E2E_ROOT}`)
  process.exit(2)
}
const actual = {}
for (const f of files.sort()) {
  const n = countRawMocks(readFileSync(path.join(E2E_ROOT, f), 'utf8'))
  if (n > 0) actual[f] = n
}
const total = Object.values(actual).reduce((a, b) => a + b, 0)

if (process.argv.includes('--update')) {
  writeFileSync(BASELINE, `${JSON.stringify({ total, files: actual }, null, 2)}\n`)
  console.log(
    `mock-contract baseline written: ${total} raw JSON mocks in ${Object.keys(actual).length} files`,
  )
  process.exit(0)
}

const pinned = JSON.parse(readFileSync(BASELINE, 'utf8')).files
const up = []
const down = []
for (const f of new Set([...Object.keys(pinned), ...Object.keys(actual)])) {
  const a = actual[f] ?? 0
  const p = pinned[f] ?? 0
  if (a > p) up.push(`  ${f}: ${a} raw JSON mocks, pinned ${p}`)
  else if (a < p) down.push(`  ${f}: ${a} raw JSON mocks, pinned ${p}`)
}
if (up.length > 0) {
  console.error(`::error::mock-contract ratchet: new unvalidated JSON mocks\n${up.join('\n')}
A mock must be something the real API could return. Send it with
  jsonValid(route, <the @crm/shared response schema>, body)   // tests/fixtures/route-helpers.ts
instead of jsonOk(...) / route.fulfill({ ...JSON }). Import the schema by path, as
tests/fixtures/mock-routes-core.ts does. Only when no @crm/shared schema covers the response,
keep the raw mock, say so in the PR, and raise the pin with: ${UPDATE_CMD}`)
}
if (down.length > 0) {
  console.error(`::error::mock-contract ratchet: fewer raw JSON mocks than pinned (good)\n${down.join('\n')}
Lower the pin so it cannot creep back up: run ${UPDATE_CMD} and commit apps/e2e/scripts/mock-contract-baseline.json`)
}
if (up.length > 0 || down.length > 0) process.exit(1)
console.log(
  `mock-contract ratchet OK: ${total} raw JSON mocks pinned in ${Object.keys(actual).length} files`,
)
