#!/usr/bin/env node
// Mock-contract ratchet (task-e2e-mock-contract E2). Counts, per file, the mocks in apps/e2e that
// nothing checks against the API contract: every `.fulfill(...)` call and every `jsonOk(...)` call,
// except a call that is visibly not JSON (a non-JSON `contentType`, or `status: 204`). A validated
// mock goes through `jsonValid(route, schema, body)` from tests/fixtures/route-helpers.ts and is not
// counted. The pinned counts only go down:
//   - a file above its pin (a new raw mock) fails;
//   - a file below its pin fails too, until the lower pin is committed (`--update`);
//   - `--update` only lowers or removes pins. Raising a pin or adding a file is a hand edit of
//     scripts/mock-contract-baseline.json, which a reviewer sees in the diff.
// Known limit: replacing one raw mock by another in the same file keeps the count, so it passes.
// Known limit: a local helper that wraps `fulfill` counts once (its own `.fulfill(`), not per call.
// Runs inside `pnpm --filter @crm/e2e lint` (CI job "Typecheck·Lint·Unit"); no browser.
import { readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const E2E_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const BASELINE = path.join(E2E_ROOT, 'scripts/mock-contract-baseline.json')
// No file is exempt: tests/fixtures/route-helpers.ts is counted too, pinned at the calls its
// jsonOk / jsonValid / noContent definitions make, so a new raw helper there raises its count.
const EXCLUDED_DIRS = new Set(['node_modules', 'playwright-report', 'test-results', 'blob-report'])
const UPDATE_CMD = 'node apps/e2e/scripts/check-mock-contract.mjs --update'
const CALL_RE = /(\.fulfill|(?<![\w$.])jsonOk)\s*\(/y

/** Index just past the string / template / comment that starts at `i`, or `i` if none starts. */
function skipNonCode(src, i) {
  const c = src[i]
  if (c === '/' && src[i + 1] === '/') {
    const end = src.indexOf('\n', i)
    return end === -1 ? src.length : end
  }
  if (c === '/' && src[i + 1] === '*') {
    const end = src.indexOf('*/', i + 2)
    return end === -1 ? src.length : end + 2
  }
  if (
    c === '/' &&
    /(^|[(,=:[!&|?{};+\-*%<>~^]|\breturn)\s*$/.test(src.slice(Math.max(0, i - 12), i))
  ) {
    let j = i + 1 // a regex literal: skip to its closing `/`, outside any [...] class
    let inClass = false
    while (j < src.length && src[j] !== '\n' && (inClass || src[j] !== '/')) {
      if (src[j] === '\\') j++
      else if (src[j] === '[') inClass = true
      else if (src[j] === ']') inClass = false
      j++
    }
    return j + 1
  }
  if (c === "'" || c === '"') {
    let j = i + 1
    while (j < src.length && src[j] !== c && src[j] !== '\n') j += src[j] === '\\' ? 2 : 1
    return j + 1
  }
  if (c === '`') {
    let j = i + 1
    while (j < src.length && src[j] !== '`') {
      if (src[j] === '\\') j += 2
      else if (src[j] === '$' && src[j + 1] === '{') j = matchClose(src, j + 2, '{', '}')
      else j++
    }
    return j + 1
  }
  return i
}

/** Index just past the `close` that balances an `open` already consumed before `i`. */
function matchClose(src, i, open, close) {
  let depth = 1
  while (i < src.length) {
    const next = skipNonCode(src, i)
    if (next !== i) {
      i = next
      continue
    }
    if (src[i] === open) depth++
    else if (src[i] === close && --depth === 0) return i + 1
    i++
  }
  return i
}

/** The argument text of every `.fulfill(` / `jsonOk(` call in code (not in strings or comments). */
function rawCallArgs(src) {
  const out = []
  let i = 0
  while (i < src.length) {
    const next = skipNonCode(src, i)
    if (next !== i) {
      i = next
      continue
    }
    CALL_RE.lastIndex = i
    const m = CALL_RE.exec(src)
    if (m && !/function\s+$/.test(src.slice(Math.max(0, i - 12), i))) {
      const start = i + m[0].length
      const end = matchClose(src, start, '(', ')')
      out.push(src.slice(start, end - 1))
      i = start
      continue
    }
    i++
  }
  return out
}

/** The text of an object literal's own properties: nested brackets and comments dropped, strings kept. */
function topLevelText(obj) {
  let out = ''
  let depth = 0
  let i = 0
  while (i < obj.length) {
    const next = skipNonCode(obj, i)
    if (next !== i) {
      if (depth === 0 && /['"`]/.test(obj[i])) out += obj.slice(i, next)
      i = next
      continue
    }
    if ('{[('.includes(obj[i])) depth++
    else if ('}])'.includes(obj[i])) depth--
    else if (depth === 0) out += obj[i]
    i++
  }
  return out
}

/** A call whose options object itself says it is not JSON: a non-JSON contentType, or a 204. */
function visiblyNotJson(args) {
  const a = args.trimStart()
  if (!a.startsWith('{')) return false
  const top = topLevelText(a.slice(1, matchClose(a, 1, '{', '}') - 1))
  const ct = /\bcontentType\s*:\s*(['"`])([^'"`]*)\1/.exec(top)
  if (ct && !/json/i.test(ct[2])) return true
  return /\bstatus\s*:\s*204\b/.test(top)
}

/** Number of raw (unvalidated) mocks in one source text. */
export function countRawMocks(src) {
  return rawCallArgs(src).filter((args) => !visiblyNotJson(args)).length
}

function selfTest() {
  const cases = [
    ['jsonOk(r, {})', 1],
    ['export function jsonOk(route: Route) {}', 0],
    ['jsonValid(r, schema, {})', 0],
    ["route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(x) })", 1],
    ['route.fulfill({ json: { a: f(1) } })', 1],
    ['route.fulfill({ status: 200, body: \'{"a":1}\' })', 1],
    ['route.fulfill(opts)', 1],
    ['route.fulfill({ ...opts })', 1],
    ["route.fulfill({ status: 204, body: '' })", 0],
    ["route.fulfill({ status: 200, contentType: 'application/pdf', body: buf })", 0],
    ["route.fulfill({ body: ')' }); route.fulfill({ status: 204 })", 1],
    ["route.fulfill({ body: `a ${f(')')} b` })", 1],
    ['// route.fulfill({ json: 1 }) and jsonOk(r, 1) in a comment', 0],
    ["const s = 'route.fulfill({ json: 1 })'", 0],
    ['myjsonOk(r, 1); x.jsonOk(r, 1)', 0],
    ["route.fulfill({ body: s.replace(/'/g, '') })", 1],
    ['const re = /\\)/; jsonOk(r, a / b)', 1],
    // Only a top-level status / contentType of the options object exempts a call.
    ['route.fulfill({ json: { status: 204 } })', 1],
    ["route.fulfill({ json: { contentType: 'application/pdf' } })", 1],
    [
      "route.fulfill({ body: JSON.stringify({ status: 204 }), contentType: 'application/json' })",
      1,
    ],
    ["route.fulfill({ status: 204 /* , contentType: 'text/plain' */ })", 0],
    ['route.fulfill({ /* status: 204 */ json: {} })', 1],
  ]
  for (const [src, want] of cases) {
    const got = countRawMocks(src)
    if (got !== want) {
      console.error(`::error::mock-contract ratchet self-test: ${src} counted ${got}, want ${want}`)
      process.exit(2)
    }
  }
}

export function listFiles(dir = '') {
  return readdirSync(path.join(E2E_ROOT, dir), { withFileTypes: true }).flatMap((e) => {
    const rel = dir ? `${dir}/${e.name}` : e.name
    if (e.isDirectory()) return EXCLUDED_DIRS.has(e.name) ? [] : listFiles(rel)
    return e.name.endsWith('.ts') ? [rel] : []
  })
}

export function countAll() {
  const actual = {}
  for (const f of listFiles().sort()) {
    const n = countRawMocks(readFileSync(path.join(E2E_ROOT, f), 'utf8'))
    if (n > 0) actual[f] = n
  }
  return actual
}

const FIX_FIRST = `Validate the mock with jsonValid first:
  jsonValid(route, <the @crm/shared response schema>, body)   // tests/fixtures/route-helpers.ts
instead of jsonOk(...) / route.fulfill(...). Import the schema by path, as
tests/fixtures/mock-routes-core.ts does. Only when no @crm/shared schema covers the response,
keep the raw mock, say why in the PR, and raise the pin by hand in
apps/e2e/scripts/mock-contract-baseline.json (--update never raises a pin).`

function main() {
  selfTest()
  const actual = countAll()
  if (listFiles().length === 0) {
    console.error(`::error::mock-contract ratchet cannot look: no .ts files under ${E2E_ROOT}`)
    process.exit(2)
  }
  const pinned = JSON.parse(readFileSync(BASELINE, 'utf8')).files
  const up = []
  const down = []
  for (const f of [...new Set([...Object.keys(pinned), ...Object.keys(actual)])].sort()) {
    const a = actual[f] ?? 0
    const p = pinned[f] ?? 0
    if (a > p) up.push(`  ${f}: ${a} raw mocks, pinned ${p}`)
    else if (a < p) down.push(`  ${f}: ${a} raw mocks, pinned ${p}`)
  }
  if (up.length > 0) {
    console.error(
      `::error::mock-contract ratchet: new unvalidated mocks\n${up.join('\n')}\n${FIX_FIRST}`,
    )
    process.exit(1)
  }
  if (process.argv.includes('--update')) {
    const files = {}
    for (const [f, p] of Object.entries(pinned)) {
      const n = Math.min(p, actual[f] ?? 0)
      if (n > 0) files[f] = n
    }
    writeFileSync(BASELINE, `${JSON.stringify({ files }, null, 2)}\n`)
    const total = Object.values(files).reduce((a, b) => a + b, 0)
    console.log(
      `mock-contract baseline lowered: ${total} raw mocks in ${Object.keys(files).length} files`,
    )
    return
  }
  if (down.length > 0) {
    console.error(`::error::mock-contract ratchet: fewer raw mocks than pinned (good)\n${down.join('\n')}
Lower the pin so it cannot creep back up: run ${UPDATE_CMD} and commit apps/e2e/scripts/mock-contract-baseline.json`)
    process.exit(1)
  }
  const total = Object.values(actual).reduce((a, b) => a + b, 0)
  console.log(
    `mock-contract ratchet OK: ${total} raw mocks pinned in ${Object.keys(actual).length} files`,
  )
}

// Real paths on both sides: through a symlinked checkout argv[1] is the link, import.meta.url is not.
if (
  process.argv[1] &&
  realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
)
  main()
