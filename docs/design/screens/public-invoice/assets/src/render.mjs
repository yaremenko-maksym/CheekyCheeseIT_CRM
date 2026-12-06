import { mkdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { frames } from './check-frames.mjs'
import { measure } from './measure.mjs'
import { overlayFit } from '../../../_foundation/assets/src/overlay-fit.mjs'
import { checkContrast } from './contrast.mjs'
import { checkStrings, checkTable } from './strings.mjs'
import { assertFixture, assertFrame, assertStable } from './asserts.mjs'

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
const outDir = join(here, '../public-invoice')
const filter = process.argv[2]
const selected = frames().filter((frame) => !filter || frame.name.includes(filter))
if (selected.length === 0) throw new Error(`No frames matched: ${filter}`)
let overlays = 0
const spec = readFileSync(join(here, '../../public-invoice.md'), 'utf8')
const tableCount = checkTable(spec)
const fixtureCount = assertFixture()
const geometry = new Map()
const contrast = []
let strings = 0
let print = 0
const glyphs = { '·': 0, '—': 0, '…': 0 }
mkdirSync(outDir, { recursive: true })
const browser = await chromium.launch()
try {
  const page = await browser.newPage({ deviceScaleFactor: 1 })
  for (const frame of selected) {
    const height = frame.paper ? 1123 : frame.width <= 375 ? 820 : 900
    await page.setViewportSize({ width: frame.width, height })
    await page.setContent(frame.html, { waitUntil: 'load' })
    const hasInter = await page.evaluate(async () => {
      await document.fonts.ready
      return [...document.fonts].some((font) => font.family === 'Inter' && font.status === 'loaded')
    })
    if (!hasInter) throw new Error(`Foundation Inter font did not load: ${frame.name}`)
    geometry.set(frame.name, await measure(page, frame))
    // Owner 2026-12-06: no child of a dialog, sheet or popover outside its padding box (none drawn here).
    const fit = await overlayFit(page)
    overlays += fit.inspected
    if (fit.offenders.length) throw new Error(`overlay fit: ${fit.offenders.join('; ')}`)
    contrast.push(...(await checkContrast(page)))
    const copy = await checkStrings(page, frame)
    strings += copy.count
    for (const glyph of Object.keys(glyphs)) glyphs[glyph] += copy[glyph]
    await assertFrame(page, frame)
    if (frame.paper) {
      const pdf = await page.pdf({ preferCSSPageSize: true, displayHeaderFooter: false })
      if (
        !/\/Type \/Pages\s+\/Count 1\b/.test(
          pdf.toString('latin1').replace(/\/Kids \[[^\]]+\]\s*/g, ''),
        )
      ) {
        throw new Error(`Print must fit one page: ${frame.name}`)
      }
      print++
    }
    await page.screenshot({ path: join(outDir, `${frame.name}.png`), fullPage: true })
  }
  const stableCount = filter ? 0 : assertStable(geometry)
  const offGrid = [...geometry.values()].reduce((sum, frame) => sum + frame.offGrid, 0)
  console.log(
    `rendered ${selected.length}; measure ${geometry.size} frames / ${offGrid} off-grid rows; ` +
      `contrast ${contrast.length} checks / ${Math.min(...contrast).toFixed(2)}:1 minimum; ` +
      `strings ${tableCount} bilingual rows / ${strings} visible segments / ${JSON.stringify(glyphs)}; ` +
      `asserts ${selected.length} frames / ${stableCount} stability comparisons / ${fixtureCount} signature fixtures / ${print} single-page PDFs; overlay fit ${overlays} overlays / 0 outside`,
  )
} finally {
  await browser.close()
}
