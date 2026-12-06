import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { frames } from './check-frames.mjs'
import { measure } from './measure.mjs'
import { overlayFit } from '../../../_foundation/assets/src/overlay-fit.mjs'
import { checkContrast } from './contrast.mjs'
import { checkStrings, checkTable } from './strings.mjs'
import { assertFrame, assertStable, counts } from './asserts.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const repo = join(here, '../../../../../..')
const appRequire = createRequire(join(repo, 'apps/e2e/package.json'))
const pw =
  process.env.PLAYWRIGHT_MODULE ??
  join(
    dirname(
      createRequire(appRequire.resolve('@playwright/test/package.json')).resolve(
        'playwright/package.json',
      ),
    ),
    'index.mjs',
  )
const { chromium } = await import(pathToFileURL(pw).href)
const outDir = join(here, '../teams')
const filter = process.argv[2]
const selected = frames().filter((frame) => !filter || frame.name.includes(filter))
if (selected.length === 0) throw new Error(`No frames matched: ${filter}`)
const spec = existsSync(join(here, '../../teams.md'))
  ? readFileSync(join(here, '../../teams.md'), 'utf8')
  : ''
const tableCount = process.env.SKIP_TABLE ? 0 : checkTable(spec)
const geometry = new Map()
const contrast = []
let strings = 0
let masked = 0
let targets = 0
let overlays = 0
const glyphs = { '·': 0, '—': 0, '…': 0 }
mkdirSync(outDir, { recursive: true })
const browser = await chromium.launch()
const failures = []
try {
  const page = await browser.newPage({ deviceScaleFactor: 1 })
  for (const frame of selected) {
    try {
      await page.setViewportSize({ width: frame.width, height: frame.height })
      await page.setContent(frame.html, { waitUntil: 'load' })
      const hasInter = await page.evaluate(async () => {
        await document.fonts.ready
        return [...document.fonts].some(
          (font) => font.family === 'Inter' && font.status === 'loaded',
        )
      })
      if (!hasInter) throw new Error(`Foundation Inter font did not load: ${frame.name}`)
      const g = await measure(page, frame)
      // Owner 2026-12-06: no child of a dialog, sheet or popover outside its padding box.
      const fit = await overlayFit(page)
      overlays += fit.inspected
      if (fit.offenders.length) throw new Error(`overlay fit: ${fit.offenders.join('; ')}`)
      geometry.set(frame.name, g)
      targets += g.targets
      contrast.push(...(await checkContrast(page)))
      const copy = await checkStrings(page)
      strings += copy.count
      for (const glyph of Object.keys(glyphs)) glyphs[glyph] += copy[glyph]
      masked += await assertFrame(page, frame)
      if (!process.env.NO_PNG)
        await page.screenshot({ path: join(outDir, `${frame.name}.png`), fullPage: true })
    } catch (e) {
      failures.push(
        `${frame.name}: ${e.message.split('\n').slice(0, 12).join(' ').replace(/\s+/g, ' ').slice(0, 400)}`,
      )
    }
  }
  if (!filter && overlays === 0)
    throw new Error('overlay fit: no dialog, sheet or popover inspected')
  if (failures.length) throw new Error(`${failures.length} failing frames:\n${failures.join('\n')}`)
  if (!filter && counts.presence === 0) throw new Error('no member rows inspected')
  const stableCount = filter ? 0 : assertStable(geometry)
  const offGrid = [...geometry.values()].reduce((sum, frame) => sum + frame.offGrid, 0)
  console.log(
    `rendered ${selected.length}; measure ${geometry.size} frames / ${offGrid} off-grid rows / ${targets} targets sized; ` +
      `contrast ${contrast.length} checks / ${Math.min(...contrast).toFixed(2)}:1 minimum; ` +
      `strings ${tableCount} bilingual rows / ${strings} visible segments / ${JSON.stringify(glyphs)}; ` +
      `asserts ${selected.length} frames / ${masked} masked-key checks / ${counts.presence} member rows without presence / ${stableCount} stability comparisons; overlay fit ${overlays} overlays / 0 outside`,
  )
} finally {
  await browser.close()
}
