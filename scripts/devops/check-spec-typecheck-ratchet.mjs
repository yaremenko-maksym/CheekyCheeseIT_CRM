#!/usr/bin/env node
// check-spec-typecheck-ratchet.mjs — type-error ratchet for apps/api spec files
// (backlog 14, 180, 271; 2026-12-15).
//
// WHY: apps/api/tsconfig.json excludes *.spec.ts / *.test.ts, so a type error
// inside a spec is never caught by `pnpm typecheck`. The spec project
// (apps/api/tsconfig.spec.json) carries thousands of historical errors, too many
// to fix in one go and too many to make it a plain blocking gate. This script
// freezes today's errors per file in scripts/devops/spec-typecheck-baseline.json
// and fails when any file gains an error (a clean file gets one, or a file's
// count rises above its baseline). A drop never fails; it prints a notice so the
// baseline can be tightened with --update.
// It compares counts: one error swapped for another in the same file passes.
//
// Usage:
//   node scripts/devops/check-spec-typecheck-ratchet.mjs            # check
//   node scripts/devops/check-spec-typecheck-ratchet.mjs --update   # rewrite baseline
// Both need `pnpm install` and a built @crm/shared; without them imports count as errors.
//
// Exit codes: 0 = no regression; 1 = regression; 2 = the instrument could not
// look (tsc crashed / types were not checked / baseline unreadable).
//
// Test seams (scripts/devops/tests/test-check-spec-typecheck-ratchet.sh):
//   SPEC_RATCHET_TSC_OUTPUT_FILE=<path>  canned tsc output instead of running tsc
//   SPEC_RATCHET_TSC_EXIT=<n>            exit status that goes with the canned output
//   SPEC_RATCHET_BASELINE=<path>         baseline path override
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const BASELINE_PATH =
  process.env.SPEC_RATCHET_BASELINE ||
  path.join(REPO_ROOT, 'scripts/devops/spec-typecheck-baseline.json')
const UPDATE = process.argv.includes('--update')
const GLOBAL_KEY = '<global>'

function blind(msg, raw) {
  console.error(`::error::spec typecheck ratchet cannot look: ${msg}`)
  if (raw !== undefined) {
    const tail = raw.split('\n').slice(-40).join('\n')
    console.error('--- tsc output (tail) ---')
    console.error(tail)
  }
  process.exit(2)
}

function runTsc() {
  const canned = process.env.SPEC_RATCHET_TSC_OUTPUT_FILE
  if (canned) {
    if (!existsSync(canned)) blind(`canned tsc output file not found: ${canned}`)
    return {
      output: readFileSync(canned, 'utf8'),
      status: Number(process.env.SPEC_RATCHET_TSC_EXIT ?? '0'),
      cwd: REPO_ROOT,
    }
  }
  const tsc = path.join(REPO_ROOT, 'apps/api/node_modules/.bin/tsc')
  if (!existsSync(tsc)) blind(`tsc binary not found at ${tsc} (run pnpm install)`)
  const res = spawnSync(
    tsc,
    ['--noEmit', '-p', 'apps/api/tsconfig.spec.json', '--pretty', 'false', '--diagnostics'],
    { cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 },
  )
  if (res.error) blind(`failed to spawn tsc: ${res.error.message}`)
  // Killed part-way (OOM, timeout): the diagnostics so far would read as an improvement.
  if (res.signal) blind(`tsc was killed by ${res.signal}`)
  // stdout + stderr both kept: stderr is the channel a crash reports on.
  return {
    output: `${res.stdout ?? ''}${res.stderr ?? ''}`,
    status: res.status ?? 1,
    cwd: REPO_ROOT,
  }
}

function parse(output, cwd) {
  const files = {}
  const diagnostics = {}
  let total = 0
  let checkSeconds = 0
  const fileRe = /^(.+?)\((\d+),(\d+)\): error (TS\d+): /
  const globalRe = /^error (TS\d+): /
  for (const line of output.split(/\r?\n/)) {
    let key = null
    const m = fileRe.exec(line)
    if (m) {
      key = path.relative(REPO_ROOT, path.resolve(cwd, m[1])).split(path.sep).join('/')
    } else if (globalRe.test(line)) {
      key = GLOBAL_KEY
    } else {
      const s = /^Check time:\s+([\d.]+)s$/.exec(line)
      if (s) checkSeconds = Number(s[1])
      continue
    }
    files[key] = (files[key] ?? 0) + 1
    ;(diagnostics[key] ??= []).push(line)
    total++
  }
  return { files, diagnostics, total, checkSeconds }
}

function sortedObject(obj) {
  return Object.fromEntries(
    Object.keys(obj)
      .sort()
      .map((k) => [k, obj[k]]),
  )
}

const { output, status, cwd } = runTsc()
const now = parse(output, cwd)

if (now.total === 0 && status !== 0)
  blind(`tsc exited ${status} with no parsable diagnostics`, output)
// tsc skips the type check after a syntax or a config error, so every type error is missing then.
if (!(now.checkSeconds > 0)) {
  blind('tsc did not check types; fix the syntax or config error below first', output)
}

const nowFileCount = Object.keys(now.files).length

if (UPDATE) {
  // tsc still checks types after an unknown compiler option, so the check time does not show it.
  const notSource = Object.keys(now.files).filter((f) => !/\.tsx?$/.test(f))
  if (notSource.length > 0)
    blind(`--update refuses a config error in ${notSource.join(', ')}; fix it first`, output)
  const baseline = {
    generated: new Date().toISOString().slice(0, 10),
    total: now.total,
    files: sortedObject(now.files),
  }
  writeFileSync(BASELINE_PATH, `${JSON.stringify(baseline, null, 2)}\n`)
  console.log(
    `Baseline written: ${path.relative(REPO_ROOT, BASELINE_PATH) || BASELINE_PATH} — ${now.total} errors in ${nowFileCount} files`,
  )
  process.exit(0)
}

if (!existsSync(BASELINE_PATH)) blind(`baseline not found: ${BASELINE_PATH}`)
let base
try {
  base = JSON.parse(readFileSync(BASELINE_PATH, 'utf8'))
} catch (e) {
  blind(`baseline unreadable: ${e.message}`)
}
if (!base || typeof base.files !== 'object' || base.files === null) {
  blind(`baseline has no "files" object: ${BASELINE_PATH}`)
}
for (const [file, count] of Object.entries(base.files)) {
  if (!Number.isInteger(count) || count < 1) {
    blind(`baseline count of ${file} is not a positive integer: ${JSON.stringify(count)}`)
  }
}

const regressions = []
const drops = []
for (const [file, count] of Object.entries(now.files)) {
  const was = base.files[file] ?? 0
  if (count > was) regressions.push({ file, count, was })
}
for (const [file, was] of Object.entries(base.files)) {
  const count = now.files[file] ?? 0
  if (count < was) drops.push({ file, count, was })
}

for (const r of regressions.sort((a, b) => a.file.localeCompare(b.file))) {
  console.log(
    `::error file=${r.file}::spec typecheck regression: ${r.file} has ${r.count} errors (baseline ${r.was})`,
  )
  for (const d of now.diagnostics[r.file].slice(0, 3)) console.log(`    ${d}`)
}
for (const d of drops.sort((a, b) => a.file.localeCompare(b.file))) {
  console.log(
    `::notice file=${d.file}::${d.file} dropped to ${d.count} errors (baseline ${d.was}); tighten with: node scripts/devops/check-spec-typecheck-ratchet.mjs --update`,
  )
}

const baseTotal = Object.values(base.files).reduce((a, b) => a + b, 0)
console.log(
  `Spec typecheck ratchet: total ${now.total} / baseline ${baseTotal}; files ${nowFileCount} / baseline ${Object.keys(base.files).length}; regressions ${regressions.length}`,
)
if (regressions.length > 0) {
  console.log(
    'FAIL: fix the new type errors above. The baseline only changes via --update, and only to record a real reduction or a renamed file.',
  )
  process.exit(1)
}
console.log('OK: no file has more type errors than its baseline')
