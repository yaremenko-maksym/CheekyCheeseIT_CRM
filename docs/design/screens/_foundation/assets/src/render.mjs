// Renders the Wave 0 HTML prototypes to PNG (design-gate: degraded — no Claude Design export).
// Usage: node render.mjs <shell|primitives> [frame-name-filter]
// Each frame = { name, w, h, dpr, html }. Output: ../<set>-v2/<name>.png, quantised to stay ≤ ~400 KB.
import { mkdirSync, mkdtempSync, writeFileSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
import { overlayFit } from './overlay-fit.mjs'

const here = dirname(fileURLToPath(import.meta.url))
// playwright comes from apps/e2e (through @playwright/test); the repo root is six levels up from here.
const PW =
  process.env.PLAYWRIGHT_MODULE ??
  join(
    dirname(
      createRequire(
        createRequire(join(here, '../../../../../../apps/e2e/package.json')).resolve(
          '@playwright/test/package.json',
        ),
      ).resolve('playwright/package.json'),
    ),
    'index.mjs',
  )
const { chromium } = await import(pathToFileURL(PW).href)
// Hosts without ImageMagick (Windows): SHARP_MODULE=<path to sharp/lib/index.js> quantises with sharp instead.
const SHARP = process.env.SHARP_MODULE
  ? (await import(pathToFileURL(process.env.SHARP_MODULE).href)).default
  : null
const [set, filter] = process.argv.slice(2)
const mod = await import(pathToFileURL(join(here, `${set}.mjs`)).href)
const outDir = join(here, '..', `${set === 'shell' ? 'shell' : 'primitives'}-v2`)
const htmlDir = process.env.HTML_OUT ?? mkdtempSync(join(tmpdir(), 'crm-render-'))
mkdirSync(outDir, { recursive: true })
mkdirSync(htmlDir, { recursive: true })

const frames = mod.frames().filter((f) => !filter || f.name.includes(filter))
if (!frames.length) {
  console.error(`no frames match ${set}${filter ? ` / ${filter}` : ''}`)
  process.exit(1)
}
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH }) // unset = the bundled browser
// Self-test: overlay fit must catch a button hanging below and one running past the right edge of a dialog.
{
  const t = await browser.newPage()
  await t.setContent(
    '<div role="dialog" style="position:absolute;left:0;top:0;width:200px;height:100px"><button style="display:block;width:50px;height:40px;margin-top:90px">a</button><button style="display:block;width:260px;height:20px">b</button></div>',
  )
  const r = (await overlayFit(t)).offenders.join(' ')
  if (!/bottom/.test(r) || !/right/.test(r)) throw new Error(`overlay fit self-test failed: ${r}`)
  await t.close()
}
let n = 0
// SOL-E-1 / SOL-E-10: the foundation frames run the same overlay-fit check as the screens, plus the owner's glyph
// rule on visible text (a visible «·», «—» or «…» fails the render). Captions ([data-note], .cap, .label-note)
// document the frames and are not UI text.
let overlays = 0
const fitBad = []
const dotBad = []
const glyphs = (page) =>
  page.evaluate(() => {
    // Visible text only (SOL-F-1): a text node counts when it paints a box of its own (Range rects, so text under
    // display:contents counts); captions, hidden layers and screen-reader-only text do not.
    const skip = (n) => {
      const el = n.parentElement
      if (!el || el.closest('[data-note],.cap,.label-note,.board > h2,script,style,.sr'))
        return true
      if (getComputedStyle(el).visibility === 'hidden') return true
      const r = document.createRange()
      r.selectNodeContents(n)
      return ![...r.getClientRects()].some((x) => x.width > 0 && x.height > 0)
    }
    const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
    const out = { dot: 0, dash: 0, ell: [] }
    for (let t = w.nextNode(); t; t = w.nextNode()) {
      if (skip(t)) continue
      const v = t.textContent
      out.dot += v.split('·').length - 1
      out.dash += v.split('—').length - 1
      if (v.includes('…')) out.ell.push(v.trim().slice(0, 40))
    }
    // An ellipsis the browser paints: text-overflow:ellipsis on a box whose content overflows it.
    for (const el of document.querySelectorAll('body *')) {
      const cs = getComputedStyle(el)
      if (cs.textOverflow !== 'ellipsis' || el.closest('[data-note],.cap,.label-note')) continue
      // SOL-G-6: painted only when the box is visible and clips horizontally (and its content overflows it).
      if (cs.visibility !== 'visible' || !['hidden', 'clip'].includes(cs.overflowX)) continue
      if (el.scrollWidth > el.clientWidth + 1)
        out.ell.push(`(painted) ${el.textContent.trim().slice(0, 40)}`)
    }
    return out
  })
// Self-test (SOL-F-1): text under display:contents and an ellipsis painted by text-overflow are both caught.
{
  const t = await browser.newPage()
  await t.setContent(
    '<div><span style="display:contents">Зберігаємо…</span></div><div style="width:40px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">Довгий текст рядка</div>' +
      // negative cases: a visible-overflow box and a hidden box paint no ellipsis
      '<div style="width:40px;white-space:nowrap;text-overflow:ellipsis">Довгий текст рядка</div><div style="width:40px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;visibility:hidden">Довгий текст рядка</div>',
  )
  const g = await glyphs(t)
  if (g.ell.length !== 2) throw new Error(`glyph self-test failed: ${JSON.stringify(g.ell)}`)
  await t.close()
}
for (const f of frames) {
  const page = await browser.newPage({
    viewport: { width: f.w, height: f.h },
    deviceScaleFactor: f.dpr ?? 1,
  })
  const htmlPath = join(htmlDir, `${f.name}.html`)
  writeFileSync(htmlPath, f.html)
  await page.goto(`file://${htmlPath}`, { waitUntil: 'networkidle' })
  await page.evaluate(() => document.fonts.ready)
  const fit = await overlayFit(page)
  overlays += fit.inspected
  if (fit.offenders.length) fitBad.push(`${f.name}: ${fit.offenders.join('; ')}`)
  const g = await glyphs(page)
  if (g.dot || g.dash || g.ell.length)
    dotBad.push(`${f.name}: «·» ${g.dot}, «—» ${g.dash}, «…» ${g.ell.join(' | ')}`)
  const png = join(outDir, `${f.name}.png`)
  await page.screenshot({ path: png, fullPage: Boolean(f.full) })
  // Lossy palette quantisation keeps dark UI crisp and the file small.
  if (SHARP) {
    const buf = await SHARP(png)
      .png({ palette: true, colors: 256, dither: 0, compressionLevel: 9 })
      .toBuffer()
    writeFileSync(png, buf)
  } else
    execFileSync('magick', [
      png,
      '-strip',
      '-dither',
      'None',
      '-colors',
      '256',
      '-define',
      'png:compression-level=9',
      `PNG8:${png}`,
    ])
  console.log(`${f.name}.png ${Math.round(statSync(png).size / 1024)} KB`)
  await page.close()
  n++
}
await browser.close()
console.log(`rendered ${n} of ${frames.length} frames`)
console.log(
  `overlay fit: ${overlays} overlays inspected, ${fitBad.length} frames with a child outside; ` +
    `glyphs: ${dotBad.length} frames with a visible «·», «—» or «…»`,
)
if (fitBad.length) throw new Error(`overlay fit:\n- ${fitBad.join('\n- ')}`)
if (dotBad.length) throw new Error(`forbidden glyphs:\n- ${dotBad.join('\n- ')}`)
if (!filter && overlays === 0) throw new Error('overlay fit: no dialog, sheet or popover inspected')
