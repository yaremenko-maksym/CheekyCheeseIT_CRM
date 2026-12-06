// Renders the home HTML prototypes to PNG and runs the frame checks (strings, asserts, measure, contrast).
// Usage: node render.mjs [frame-name-filter]. Playwright: PLAYWRIGHT_MODULE=<path to playwright/index.mjs>,
// else resolved through apps/e2e. Output: ../home/<name>.png and ../home/checks.json.
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
import { frames } from './home.mjs'
import { assertFixtures } from './data.mjs'
import { overlayFit } from '../../../_foundation/assets/src/overlay-fit.mjs'
let overlays = 0
const fitBad = []

const here = dirname(fileURLToPath(import.meta.url))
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
const filter = process.argv[2]
const outDir = join(here, '..', 'home')
mkdirSync(outDir, { recursive: true })
let magick = true
try {
  execFileSync('magick', ['-version'], { stdio: 'ignore' })
} catch {
  magick = false
}

// ---------- asserts (fixtures) ----------
const asserts = { fixtures: assertFixtures(), frame: 0, frameFail: [] }

// ---------- strings (node side, over every frame's visible text and accessible names) ----------
const STR_RULES = [
  [/[ыэъё]/i, 'Russian letter'],
  [/·/, '«·» separator (OD-1)'],
  [/[—]|\s–\s/, '«—» dash (OD-2)'],
  [/…|\.\.\./, '«…» truncation (OD-7)'],
  [/\$\s?\d/, '«$» amount'],
  [/ACCOUNTANT|[Бб]ухгалтер/, 'retired ACCOUNTANT copy'],
  [/\bundefined\b|\bNaN\b/, 'placeholder text'],
  [/(^|[\s>(])-\d[\d  ]*,\d{2}/, 'hyphen-minus amount'],
]
const strings = { frames: 0, checks: 0, fail: [], counts: { dot: 0, dash: 0, ellipsis: 0 } }
const all = frames()
for (const f of all) {
  const text = f.html.replace(/<style>[\s\S]*?<\/style>|<script>[\s\S]*?<\/script>/g, '')
  const visible = text.replace(/<[^>]*>/g, ' ')
  const attrs = [...text.matchAll(/(?:aria-label|title)="([^"]*)"/g)].map((m) => m[1]).join(' ')
  for (const [re, why] of STR_RULES) {
    strings.checks++
    if (re.test(visible) || re.test(attrs)) strings.fail.push(`${f.name}: ${why}`)
  }
  strings.counts.dot += (visible + attrs).split('·').length - 1
  strings.counts.dash += (visible + attrs).split('—').length - 1
  strings.counts.ellipsis += (visible + attrs).split('…').length - 1
  strings.frames++
  // Frame asserts: each state carries its role / live region; the desktop chip names the drawn role.
  const need = []
  if (f.name.includes('-loading-'))
    need.push([/role="status" aria-label="Завантаження дашборда"/, 'loading status'])
  if (f.name.includes('-error-')) need.push([/role="alert"/, 'error alert'])
  if (f.name.includes('-offline-')) need.push([/Немає з’єднання/, 'offline strip'])
  if (f.name.includes('-confirm-'))
    need.push([/role="dialog"[^>]*aria-label="Виплатити зарплату"/, 'confirm dialog'])
  if (/^senior-(375|1440)$/.test(f.name))
    need.push(
      [/Частка CheekyCheeseIT до сплати/, 'senior strip'],
      [/Очікують вашого рішення/, 'approvals'],
    )
  if (/-empty-/.test(f.name)) need.push([/немає|Немає/, 'empty copy'])
  for (const [re, why] of need) {
    asserts.frame++
    if (!re.test(f.html)) asserts.frameFail.push(`${f.name}: ${why}`)
  }
}

// ---------- measure + contrast (in the page) ----------
function inPage(coarse) {
  const out = {
    overflow: [],
    ellipsis: 0,
    clipped: [],
    targets: 0,
    small: [],
    offGrid: [],
    rows: 0,
    contrast: [],
  }
  const dev = document.querySelector('.device')
  if (dev && dev.scrollWidth > dev.clientWidth + 1)
    out.overflow.push(`device ${dev.scrollWidth}>${dev.clientWidth}`)
  for (const c of document.querySelectorAll('.content, main .col'))
    if (c.scrollWidth > c.clientWidth + 1)
      out.overflow.push(`${c.className.slice(0, 20)} ${c.scrollWidth}>${c.clientWidth}`)
  for (const el of document.querySelectorAll('body *')) {
    const cs = getComputedStyle(el)
    if (
      cs.textOverflow === 'ellipsis' &&
      el.scrollWidth > el.clientWidth + 1 &&
      el.textContent.trim()
    )
      out.ellipsis++
    if (
      cs.whiteSpace === 'nowrap' &&
      el.children.length === 0 &&
      el.getBoundingClientRect().width > 1 &&
      el.scrollWidth > el.clientWidth + 1 &&
      cs.overflow !== 'visible'
    )
      out.clipped.push(el.textContent.trim().slice(0, 30))
  }
  // Targets: coarse ≥ 44 high, fine ≥ 24 × 24.
  const sel = '[role=button],button,a[href],.iconbtn,.btn,[role=tab]'
  for (const el of document.querySelectorAll(sel)) {
    if (!el.offsetParent || el.closest('[aria-hidden="true"]')) continue
    const r = el.getBoundingClientRect()
    if (!r.width || r.top > innerHeight || r.bottom < 0) continue
    out.targets++
    const min = coarse ? 44 : 24
    if (r.height + 0.5 < min || (!coarse && r.width + 0.5 < 24))
      out.small.push(
        `${(el.getAttribute('aria-label') || el.textContent).trim().slice(0, 24)} ${Math.round(r.width)}x${Math.round(r.height)}`,
      )
  }
  // Owner 2026-12-06 («where is the grid»): from 640 (tablet 2 × 2, desktop 3 or 4 tracks) the decision card's cells sit on the «Зведення» tracks:
  // each cell starts where the tile of its column starts, and the actions end where the last tile ends.
  if (innerWidth >= 640) {
    const tiles = [...document.querySelectorAll('section[aria-label="Зведення"] [data-tile]')].map(
      (t) => t.getBoundingClientRect(),
    )
    for (const card of document.querySelectorAll('[data-dcard]')) {
      if (!tiles.length) {
        out.offGrid.push('decision card without a summary grid to align to')
        continue
      }
      for (const cell of card.querySelectorAll('[data-dcol]')) {
        const r = cell.getBoundingClientRect()
        const t = tiles[+cell.dataset.dcol]
        out.rows++
        if (!t || Math.abs(r.left - t.left) > 1)
          out.offGrid.push(
            `decision card col ${cell.dataset.dcol} at ${Math.round(r.left)}, tile at ${t ? Math.round(t.left) : '?'}`,
          )
        if (cell.hasAttribute('data-dend') && Math.abs(r.right - tiles.at(-1).right) > 1)
          out.offGrid.push(
            `decision card actions end ${Math.round(r.right)}, last tile ends ${Math.round(tiles.at(-1).right)}`,
          )
      }
    }
  }
  // One grid: in each list, every amount ends on one x and every status pill ends on one x.
  for (const list of document.querySelectorAll('[data-grid]')) {
    const edges = (q) =>
      [...list.querySelectorAll(q)]
        .filter((e) => e.offsetParent)
        .map((e) => Math.round(e.getBoundingClientRect().right))
    for (const q of ['[data-track=amount]', '[data-slot=status]', '[data-slot=action]']) {
      const e = edges(q)
      out.rows += e.length
      if (e.length > 1 && Math.max(...e) - Math.min(...e) > 1)
        out.offGrid.push(`${q} ${Math.min(...e)}..${Math.max(...e)}`)
    }
    const tiles = [...list.querySelectorAll(':scope > [data-tile]')].map((t) =>
      t.getBoundingClientRect(),
    )
    const byTop = {}
    for (const t of tiles) (byTop[Math.round(t.top)] ??= []).push(Math.round(t.height))
    for (const hs of Object.values(byTop))
      if (Math.max(...hs) - Math.min(...hs) > 1) out.offGrid.push(`tiles ${hs.join('/')}`)
  }
  // Overlap: inside a row, the type label never runs into the project (fixed type track).
  for (const t of document.querySelectorAll('.txn .typ')) {
    const pr = t.parentElement.querySelector('.proj')
    const a = t.getBoundingClientRect()
    const b = pr?.getBoundingClientRect()
    // only when both sit on one line: below 552 the meta line wraps the project under the type
    if (
      pr &&
      pr.textContent.trim() &&
      Math.abs(a.top - b.top) < 4 &&
      a.left + t.scrollWidth > b.left + 0.5
    )
      out.offGrid.push(`type overlaps project «${t.textContent.trim()}»`)
  }
  // Contrast: text colour against the first opaque background up the tree, both resolved through a canvas.
  const cv = document.createElement('canvas').getContext('2d', { willReadFrequently: true })
  const rgb = (c) => {
    cv.clearRect(0, 0, 1, 1)
    cv.fillStyle = '#000'
    cv.fillStyle = c
    cv.fillRect(0, 0, 1, 1)
    return [...cv.getImageData(0, 0, 1, 1).data]
  }
  const lum = ([r, g, b]) =>
    [r, g, b]
      .map((v) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
      .reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0)
  const seen = new Set()
  for (const el of document.querySelectorAll('body *')) {
    if (!el.offsetParent || el.closest('[aria-hidden="true"], .skel, .kbd, .status, .island'))
      continue
    const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())
    if (!own) continue
    const cs = getComputedStyle(el)
    if (parseFloat(cs.opacity) < 1 || el.closest('.dis')) continue
    let bg = null
    for (let p = el; p; p = p.parentElement) {
      const c = rgb(getComputedStyle(p).backgroundColor)
      if (c[3] === 255) {
        bg = c
        break
      }
    }
    if (!bg) bg = [10, 10, 10, 255]
    const fg = rgb(cs.color)
    const a = fg[3] / 255
    const mix = fg.slice(0, 3).map((v, i) => v * a + bg[i] * (1 - a))
    const L1 = lum(mix)
    const L2 = lum(bg)
    const ratio = (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05)
    const key = `${cs.color}|${bg}`
    if (seen.has(key)) continue
    seen.add(key)
    const large =
      parseFloat(cs.fontSize) >= 24 || (parseFloat(cs.fontSize) >= 18.66 && +cs.fontWeight >= 700)
    out.contrast.push({
      ratio: Math.round(ratio * 100) / 100,
      min: large ? 3 : 4.5,
      t: el.textContent.trim().slice(0, 24),
    })
  }
  return out
}

const browser = await chromium.launch()
const report = {
  frames: [],
  measure: {
    checked: 0,
    overflow: 0,
    ellipsis: 0,
    clipped: 0,
    targets: 0,
    small: 0,
    rows: 0,
    offGrid: 0,
  },
  contrast: { pairs: 0, fail: 0, lowest: 99 },
}
const list = all.filter((f) => !filter || f.name.includes(filter))
if (list.length === 0) throw new Error(`No frames matched: ${filter}`)
for (const f of list) {
  const ctx = await browser.newContext({
    viewport: { width: f.w, height: f.h },
    deviceScaleFactor: f.dpr,
  })
  const page = await ctx.newPage()
  await page.setContent(f.html, { waitUntil: 'networkidle' })
  await page.evaluate(() => document.fonts.ready)
  // Owner 2026-12-06: no child of a dialog, sheet or popover outside its padding box.
  const fit = await overlayFit(page)
  overlays += fit.inspected
  if (fit.offenders.length) fitBad.push(`${f.name}: ${fit.offenders.join('; ')}`)
  const coarse = f.w < 1024
  const m = await page.evaluate(inPage, coarse)
  const r = report.measure
  r.checked++
  r.overflow += m.overflow.length
  r.ellipsis += m.ellipsis
  r.clipped += m.clipped.length
  r.targets += m.targets
  r.small += m.small.length
  r.rows += m.rows
  r.offGrid += m.offGrid.length
  for (const c of m.contrast) {
    report.contrast.pairs++
    report.contrast.lowest = Math.min(report.contrast.lowest, c.ratio)
    if (c.ratio < c.min) report.contrast.fail++
  }
  const bad = [
    ...m.overflow,
    ...m.clipped.map((c) => `clipped «${c}»`),
    ...m.small.map((s) => `small ${s}`),
    ...m.offGrid,
    ...m.contrast.filter((c) => c.ratio < c.min).map((c) => `contrast ${c.ratio} «${c.t}»`),
  ]
  if (m.ellipsis) bad.push(`ellipsis ${m.ellipsis}`)
  report.frames.push({ name: f.name, bad })
  let clip
  if (f.fit) {
    const end = await page.evaluate(() => {
      const e = document.querySelector('[data-fit-end]')
      return e ? e.getBoundingClientRect().bottom : 0
    })
    clip = { x: 0, y: 0, width: f.w, height: Math.min(f.h, Math.ceil(end + f.fit)) }
  }
  const file = join(outDir, `${f.name}.png`)
  await page.screenshot({ path: file, clip })
  if (magick) execFileSync('magick', [file, '-colors', '256', file])
  await ctx.close()
  console.log(`${f.name}${bad.length ? `  !! ${bad.join('; ')}` : ''}`)
}
await browser.close()
// 2-space indent + final newline: the form prettier keeps, so a render never breaks `check-formatting`.
writeFileSync(
  join(outDir, 'checks.json'),
  `${JSON.stringify({ asserts, strings, ...report }, null, 2)}\n`,
)
const m = report.measure
console.log(
  `asserts: fixtures ${asserts.fixtures} checks, frame ${asserts.frame} checks, ${asserts.frameFail.length} failures ${asserts.frameFail.join(' | ')}`,
)
console.log(
  `strings: ${strings.frames} frames, ${strings.checks} checks, ${strings.fail.length} failures ${strings.fail.slice(0, 5).join(' | ')}; «·» ${strings.counts.dot} «—» ${strings.counts.dash} «…» ${strings.counts.ellipsis}`,
)
console.log(
  `measure: ${m.checked} frames, overflow ${m.overflow}, ellipsis ${m.ellipsis}, clipped ${m.clipped}, targets ${m.targets} (${m.small} small), grid ${m.rows} cells (${m.offGrid} off-grid)`,
)
console.log(
  `contrast: ${report.contrast.pairs} pairs, ${report.contrast.fail} below AA, lowest ${report.contrast.lowest}:1`,
)
// SOL-D-11: a recorded failure is a failed run, not a line in a report.
const failed =
  asserts.frameFail.length +
  strings.fail.length +
  strings.counts.dot +
  strings.counts.dash +
  strings.counts.ellipsis +
  m.overflow +
  m.ellipsis +
  m.clipped +
  m.small +
  m.offGrid +
  report.contrast.fail
if (failed) {
  console.error(`FAIL: ${failed} recorded failures`)
  process.exitCode = 1
}
// Overlay fit: fail on any offender, and on a full run that inspected no overlay at all.
console.log(
  `overlay fit: ${overlays} overlays inspected, ${fitBad.length} frames with a child outside`,
)
if (fitBad.length) throw new Error(`overlay fit:\n- ${fitBad.join('\n- ')}`)
if (!filter && overlays === 0) throw new Error('overlay fit: no dialog, sheet or popover inspected')
