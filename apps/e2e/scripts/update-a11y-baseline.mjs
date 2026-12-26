#!/usr/bin/env node
/**
 * Rewrites `a11y-baseline.json` from a full run of `tests/a11y-pages.spec.ts`:
 *
 *   pnpm --filter @crm/e2e a11y:baseline
 *
 * Local only: in CI it refuses, a red ratchet there is a finding and not a file to regenerate. It
 * writes only after every page of the run loaded, and always all pages.
 *
 * It refuses to raise a count or to add a rule, and lists them. `--allow-growth` writes them anyway:
 * for a page that is new, or a violation that is accepted.
 */
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

if (process.env.CI) {
  console.error('a11y:baseline: refusing to rewrite the baseline in CI')
  process.exit(1)
}

const e2eRoot = resolve(import.meta.dirname, '..')
const parts = mkdtempSync(join(tmpdir(), 'a11y-parts-'))
// Playwright's own file under this Node, not `pnpm`: that is a script on Windows, which needs a
// shell to start, and a shell splits the --grep value.
const cli = createRequire(import.meta.url).resolve('@playwright/test/cli')
const args = [cli, 'test', 'tests/a11y-pages.spec.ts', '--project=chromium']
/** `<path> @<width>` -> role -> its counts */
const pages = {}
// No process.exit inside: it would skip the `finally`.
try {
  const run = spawnSync(process.execPath, [...args, '--grep', 'axe on every shell page'], {
    cwd: e2eRoot,
    stdio: 'inherit',
    env: { ...process.env, A11Y_PARTS_DIR: parts },
  })
  if (run.status !== 0) {
    throw new Error('a11y:baseline: the run failed, the baseline is unchanged', {
      cause: run.error,
    })
  }
  for (const file of readdirSync(parts).sort()) {
    const { key, role, counts } = JSON.parse(readFileSync(join(parts, file), 'utf8'))
    const sorted = Object.fromEntries(Object.entries(counts).sort(([a], [b]) => (a < b ? -1 : 1)))
    pages[key] = { ...pages[key], [role]: sorted }
  }
} finally {
  rmSync(parts, { recursive: true, force: true })
}

const baseline = {}
for (const key of Object.keys(pages).sort()) {
  const byRole = Object.entries(pages[key])
  const same = new Set(byRole.map(([, counts]) => JSON.stringify(counts))).size === 1
  for (const [role, counts] of byRole) {
    // a clean page has no entry: what is not listed must be clean
    if (Object.keys(counts).length > 0) baseline[same ? key : `${key} ${role}`] = counts
  }
}

const file = join(e2eRoot, 'a11y-baseline.json')
const old = JSON.parse(readFileSync(file, 'utf8'))
const grown = Object.entries(pages).flatMap(([key, byRole]) =>
  Object.entries(byRole).flatMap(([role, counts]) => {
    const before = old[`${key} ${role}`] ?? old[key] ?? {}
    return Object.entries(counts)
      .filter(([rule, count]) => count > (before[rule] ?? 0))
      .map(([rule, count]) => `  ${key} ${role}: ${rule} ${before[rule] ?? 0} -> ${count}`)
  }),
)
if (grown.length > 0) console.error(`a11y:baseline: these counts grew:\n${grown.join('\n')}`)
if (grown.length > 0 && !process.argv.includes('--allow-growth')) {
  console.error('a11y:baseline: the baseline is unchanged; --allow-growth writes it anyway')
  process.exit(1)
}
writeFileSync(file, `${JSON.stringify(baseline, null, 2)}\n`)
console.log(
  `a11y:baseline: ${Object.keys(pages).length} pages, ${Object.keys(baseline).length} entries`,
)
