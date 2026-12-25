#!/usr/bin/env node
/**
 * Rewrites `a11y-baseline.json` from a full run of `tests/a11y-pages.spec.ts`:
 *
 *   pnpm --filter @crm/e2e a11y:baseline
 *
 * Local only: in CI it refuses, a red ratchet there is a finding and not a file to regenerate. It
 * writes only after every page of the run loaded, and always all pages, so it takes no arguments.
 */
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

if (process.env.CI) {
  console.error('a11y:baseline: refusing to rewrite the baseline in CI')
  process.exit(1)
}

const e2eRoot = resolve(import.meta.dirname, '..')
const parts = mkdtempSync(join(tmpdir(), 'a11y-parts-'))
const args = ['exec', 'playwright', 'test', 'tests/a11y-pages.spec.ts', '--project=chromium']
const run = spawnSync('pnpm', [...args, '--grep', 'axe on every shell page'], {
  cwd: e2eRoot,
  stdio: 'inherit',
  env: { ...process.env, A11Y_PARTS_DIR: parts },
})
if (run.status !== 0) {
  console.error('a11y:baseline: the run failed, the baseline is unchanged')
  process.exit(1)
}

/** `<path> @<width>` -> role -> its counts */
const pages = {}
for (const file of readdirSync(parts).sort()) {
  const { key, role, counts } = JSON.parse(readFileSync(join(parts, file), 'utf8'))
  const sorted = Object.fromEntries(Object.entries(counts).sort(([a], [b]) => (a < b ? -1 : 1)))
  pages[key] = { ...pages[key], [role]: sorted }
}
rmSync(parts, { recursive: true })

const baseline = {}
for (const key of Object.keys(pages).sort()) {
  const byRole = Object.entries(pages[key])
  const same = new Set(byRole.map(([, counts]) => JSON.stringify(counts))).size === 1
  for (const [role, counts] of byRole) {
    // a clean page has no entry: what is not listed must be clean
    if (Object.keys(counts).length > 0) baseline[same ? key : `${key} ${role}`] = counts
  }
}
writeFileSync(join(e2eRoot, 'a11y-baseline.json'), `${JSON.stringify(baseline, null, 2)}\n`)
console.log(
  `a11y:baseline: ${Object.keys(pages).length} pages, ${Object.keys(baseline).length} entries`,
)
