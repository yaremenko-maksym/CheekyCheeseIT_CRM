// Renders the finance-list HTML prototypes to PNG (design-gate: degraded — no Claude Design export).
// Usage: node render.mjs [frame-name-filter]
// Playwright: PLAYWRIGHT_MODULE=<path to playwright(-core)/index.mjs>, else resolved through apps/e2e.
// Output: ../finance-list/<name>.png. Quantised with ImageMagick when `magick` is on PATH.
import { mkdirSync, mkdtempSync, writeFileSync, statSync, readdirSync, readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
import { frames } from './check-frames.mjs'
import { assertFixtures } from './round1.mjs'
import { swipeContrast, textContrast, nonTextContrast } from './contrast.mjs'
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
const outDir = join(here, '..', 'finance-list')
const htmlDir = process.env.HTML_OUT ?? mkdtempSync(join(tmpdir(), 'crm-finance-list-'))
mkdirSync(outDir, { recursive: true })

let magick = true
try {
  execFileSync('magick', ['-version'], { stdio: 'ignore' })
} catch {
  magick = false
}

console.log(`fixtures add up: ${assertFixtures()} records checked`)
const sc = swipeContrast()
const del = sc.rows.find((r) => r.tone === 'del').ratio
console.log(`swipe «Видалити» label: ${sc.before}:1 (foundation) -> ${del}:1 (this screen)`)
const tc = textContrast()
console.log(
  `pills and muted text: lowest ${Math.min(...tc.map((r) => r.ratio))}:1 over ${tc.length} pairs`,
)
const nt = nonTextContrast()
console.log(
  `non-text (switch tracks, knobs): lowest ${Math.min(...nt.map((r) => r.ratio))}:1 over ${nt.length} pairs`,
)
const all = frames()
// Frame checks (P7, P10, P13), over every frame, before any render: no placeholder text; the pager
// and the match line equal the rows drawn (`data-tx`); no search icon where the page has no search.
const bad = []
let strChecked = 0
let strBad = 0
for (const f of all) {
  const text = f.html.replace(/<style>[\s\S]*?<\/style>/g, '')
  if (/\bundefined\b|\bNaN\b/.test(text)) bad.push(`${f.name}: placeholder text`)
  // Strings (ported from the foundation `strings.mjs` checks this screen needs): no Russian letters,
  // one money format «1 200,00 USD» (no «$» amount), no retired ACCOUNTANT copy (#1519–#1529).
  const visible = text.replace(/<[^>]*>/g, ' ')
  const attrs = [...text.matchAll(/(?:aria-label|title)="([^"]*)"/g)].map((m) => m[1]).join(' ')
  for (const [re, why] of [
    [/[ыэъё]/i, 'Russian letter'],
    [/\$\s?\d/, '«$» amount'],
    [/ACCOUNTANT|[Бб]ухгалтер/, 'retired ACCOUNTANT copy'],
    // OP-30: one sign per amount — «−−», «+−», «−+», a hyphen-minus sign or a sign after «≈» typed twice
    [/[\u2212+\-]\s?[\u2212+]\d|(^|[\s>(])-\d[\d\u00a0 ]*,\d{2}/, 'double or hyphen-minus sign'],
  ])
    if (re.test(visible) || re.test(attrs)) {
      bad.push(`${f.name}: ${why}`)
      strBad++
    }
  strChecked++
  const n = (f.html.match(/ data-tx[\s>]/g) ?? []).length
  const p = f.html.match(/data-pager="(\d+)-(\d+)"/)
  if (p && +p[2] - +p[1] + 1 !== n) bad.push(`${f.name}: pager ${p[1]}–${p[2]}, ${n} rows drawn`)
  // R3-07: the match line counts matches; the page draws at most its 50-row window of them.
  const m = f.html.match(/data-match="(\d+)"/)
  if (m && Math.min(+m[1], 50) !== n)
    bad.push(`${f.name}: «Показано ${m[1]}», ${n} rows drawn (expected ${Math.min(+m[1], 50)})`)
  if (/^(error|loading|offline-cold)-/.test(f.name) && f.html.includes('які можна валідувати'))
    bad.push(`${f.name}: preset count with no data (R4-07)`)
  if (/^(role-junior|role-drop|drop-)/.test(f.name) && f.html.includes('aria-label="Пошук"'))
    bad.push(`${f.name}: search icon on a page without search`)
}
if (bad.length) throw new Error(`frames do not add up:\n- ${bad.join('\n- ')}`)
console.log(`frames add up: ${all.length} checked`)
console.log(`strings: ${strChecked} frames checked, ${strBad} failures`)
const list = all.filter((f) => !filter || f.name.includes(filter))
// The money-list dock overlays the scrollport. Its trailing spacer lets the final row
// clear the dock plus a 16 px gap at scroll end.
const dockRule = () => {
  const dock = document.querySelector('.dock')
  if (!dock) return [0, '']
  const content = dock.closest('.device')?.querySelector('.content')
  const spacer = content?.lastElementChild
  if (!spacer) return [1, 'dock has no scroll clearance']
  const required = content.getBoundingClientRect().bottom - dock.getBoundingClientRect().top + 16
  const reserved = spacer.getBoundingClientRect().height
  return [
    1,
    reserved + 0.5 < required ? `dock clearance ${reserved}px, expected ${required}px` : '',
  ]
}

// Surviving type and project cells must fit their tracks.
const typeRule = () => {
  const bad = []
  let n = 0
  for (const tr of document.querySelectorAll('tbody tr[data-tx]')) {
    if (!tr.offsetParent) continue
    n++
    for (const el of tr.querySelectorAll('.ttype, .tproj')) {
      const cell = el.closest('td').getBoundingClientRect()
      const r = el.getBoundingClientRect()
      if (el.scrollWidth > el.clientWidth + 1 || r.right > cell.right + 0.5)
        bad.push(el.textContent.trim())
    }
  }
  return [n, bad]
}
// R3-09: the desktop toolbar never wraps and never runs past its own row (§3.3).
const toolbarRule = () =>
  [...document.querySelectorAll('[role="searchbox"]')]
    .map((s) => [s, s.parentElement])
    .filter(([, row]) => row.children.length > 1)
    .map(([s, row]) => {
      const edge = row.getBoundingClientRect().right + 0.5
      const h = s.getBoundingClientRect().height + 1
      // the empty `grow` spacer has no width and may sit one gap past the edge: not content
      return [...row.children]
        .map((c) => [c, c.getBoundingClientRect()])
        .filter(([, r]) => r.width > 0 && (r.right > edge || r.height > h))
        .map(([c]) => c)
        .map((c) => c.textContent.trim().slice(0, 24) || c.tagName)
    })
// R6-19 lesson: density follows the pointer, not the frame name. A frame is coarse when it is a phone
// or tablet (< 1024) or a touch desktop (`.device.touch`, `-touch-` names); every interactive control,
// menu items included, is then ≥ 44 px high (the foundation coarse target); at a fine pointer ≥ 24 × 24
// (WCAG 2.5.8). Returns [controls measured, failures].
const targetRule = (coarse) => {
  const sel =
    '[role=button],[role=menuitem],[role=switch],[role=tab],[role=checkbox],[role=searchbox],[role=combobox],[role=link],a[href],button,summary,.iconbtn,.btn,input,textarea'
  const bad = []
  let n = 0
  for (const el of document.querySelectorAll(sel)) {
    if (!el.offsetParent || el.closest('[aria-hidden="true"]')) continue
    const r = el.getBoundingClientRect()
    if (!r.width || r.bottom < 0 || r.top > innerHeight) continue
    n++
    const min = coarse ? 44 : 24
    const field = el.matches('input,textarea,[role=searchbox],[role=combobox]')
    const fs = parseFloat(getComputedStyle(el).fontSize)
    if (coarse && field && fs < 16) bad.push(`input font ${fs} px`)
    if (r.height < min - 0.5 || r.width < min - 0.5)
      bad.push(
        `${(el.getAttribute('aria-label') || el.textContent).trim().slice(0, 24)} ${Math.round(r.width)}×${Math.round(r.height)}`,
      )
  }
  return [n, bad]
}
// R4-01: money-safety text in a table row is never cut — the write marker, the status pill (≥ 48 px,
// whole label, never clipped by its container) and the whole signed amount with its code.
// Returns [cells measured, failures].
const moneyFitRule = () => {
  const bad = []
  let n = 0
  const cut = (el) => {
    const r = el.getBoundingClientRect()
    const box = el.closest('td').getBoundingClientRect()
    let clip = el.parentElement
    while (clip && clip.tagName !== 'TD' && getComputedStyle(clip).overflow === 'visible')
      clip = clip.parentElement
    const c = clip ? clip.getBoundingClientRect() : box
    return (
      el.scrollWidth > el.clientWidth + 1 ||
      r.right > Math.min(box.right, c.right) + 0.5 ||
      r.left < c.left - 0.5
    )
  }
  for (const tr of document.querySelectorAll('tbody tr[data-tx]')) {
    if (!tr.offsetParent) continue
    for (const el of tr.querySelectorAll('.pill, [role=status], .amount')) {
      n++
      const w = el.getBoundingClientRect().width
      const label = el.textContent.trim().slice(0, 24)
      if (cut(el)) bad.push(`cut «${label}»`)
      else if (el.matches('.pill, [role=status]') && w < 48)
        bad.push(`«${label}» ${Math.round(w)} px`)
    }
  }
  // a floating result pill's amount is never clipped by the pill or its action (R4-03)
  for (const el of document.querySelectorAll('[data-pill-l1] .amount')) {
    n++
    const p = el.closest('[role=status]').getBoundingClientRect()
    const r = el.getBoundingClientRect()
    const btn = el.closest('[role=status]').querySelector('.btn')?.getBoundingClientRect()
    if (
      r.right > p.right ||
      (btn && r.right > btn.left && r.bottom > btn.top && r.top < btn.bottom)
    )
      bad.push(`pill amount cut «${el.textContent.trim()}»`)
  }
  return [n, bad]
}
// Owner look 2026-11-30 (item 2), for the rows the foundation geometry `pill` assert does not reach (the DROP rows,
// [data-prow]): the status pill ends on the amount's END edge and sits on line 2, right under line 1.
// Returns [pills measured, failures].
const prowPillRule = () => {
  const bad = []
  let n = 0
  for (const row of document.querySelectorAll('[data-prow]')) {
    const pill = row.querySelector('[data-slot=status]')
    const amt = row.querySelector('[data-track=amount]')
    if (!pill || !amt || !pill.getBoundingClientRect().width) continue
    n++
    const p = pill.getBoundingClientRect()
    const a = amt.getBoundingClientRect()
    if (Math.abs(p.right - a.right) > 0.5)
      bad.push(
        `«${pill.textContent.trim()}» ends ${(p.right - a.right).toFixed(1)} px off the amount edge`,
      )
    // line 1 is the title + amount row (a title may wrap); line 2 starts right under it
    const l1 = (
      amt.parentElement.matches('[data-l1]') ? amt.parentElement : amt
    ).getBoundingClientRect()
    if (p.top < l1.bottom - 0.5 || p.top > l1.bottom + 8)
      bad.push(`«${pill.textContent.trim()}» is not on line 2`)
  }
  return [n, bad]
}
// DROP rows on two lines (owner look 2026-11-30, the `lines` assert for [data-prow]): line 2 ([data-l2]) is ONE
// line box, and nothing but a row-level message ([data-msg]) follows it. A title may wrap (OD-7). Returns
// [rows measured, failures, typical rows' line counts as {lines: count}].
const prowLinesRule = () => {
  const bad = []
  const lines = {}
  let n = 0
  for (const row of document.querySelectorAll('[data-prow]')) {
    const l2 = row.querySelector('[data-l2]')
    if (!l2 || !l2.getBoundingClientRect().width) continue
    n++
    const name = row.querySelector('.t-body')?.textContent.trim()
    if (l2.getBoundingClientRect().height > 26) bad.push(`«${name}» line 2 wraps`)
    // the block that holds line 1 and line 2; anything after it is a third line unless it is a message
    const block = [...row.querySelectorAll('.col > *')].find((e) => e.contains(l2))
    const extra = [...block.parentElement.children].slice(
      [...block.parentElement.children].indexOf(block) + 1,
    )
    if (extra.some((e) => !e.matches('[data-msg]'))) bad.push(`«${name}» has a third line`)
    // line count: the title's lines, plus line 2 when it sits under the title (else it shares the title's 2nd line)
    const tEl = row.querySelector('.t-body')
    const t = tEl.getBoundingClientRect()
    const tl = Math.round(t.height / parseFloat(getComputedStyle(tEl).lineHeight))
    const k = l2.getBoundingClientRect().top >= t.bottom - 1 ? tl + 1 : Math.max(tl, 2)
    if (!extra.length) lines[k] = (lines[k] || 0) + 1
    if (!extra.length && k > 2) bad.push(`«${name}» takes ${k} lines`)
  }
  return [n, bad, lines]
}
// R4-16: every rendered off switch — its track outline (or the track when it has none) against the
// nearest opaque surface under it, resolved by the browser (canvas), not a token guess. ≥ 3:1.
const switchRule = () => {
  const cv = document.createElement('canvas').getContext('2d', { willReadFrequently: true })
  const rgb = (c) => {
    cv.clearRect(0, 0, 1, 1)
    cv.fillStyle = '#000'
    cv.fillStyle = c
    cv.fillRect(0, 0, 1, 1)
    const [r, g, b, a] = cv.getImageData(0, 0, 1, 1).data
    return a ? [r, g, b] : null
  }
  const lum = ([r, g, b]) =>
    [r, g, b]
      .map((v) => v / 255)
      .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
      .reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0)
  const out = []
  for (const sw of document.querySelectorAll('[role=switch][aria-checked=false]')) {
    if (!sw.offsetParent) continue
    const track = sw.querySelector('span') ?? sw
    const shadow = getComputedStyle(track).boxShadow.match(
      /(rgba?\([^)]*\)|oklch\([^)]*\)|color\([^)]*\))/,
    )
    const edge = rgb(shadow ? shadow[1] : getComputedStyle(track).backgroundColor)
    let el = sw.parentElement
    let surf = null
    while (el && !surf) {
      const bg = getComputedStyle(el).backgroundColor
      if (bg && !/rgba\(0, 0, 0, 0\)|transparent/.test(bg)) surf = rgb(bg)
      el = el.parentElement
    }
    surf ??= [0, 0, 0]
    if (!edge) continue
    const [a, b] = [lum(edge), lum(surf)].sort((x, y) => y - x)
    out.push(Math.round(((a + 0.05) / (b + 0.05)) * 100) / 100)
  }
  return out
}
const layoutSnapshot = () => {
  const box = (el) => {
    if (!el) return null
    const { x, y, width, height } = el.getBoundingClientRect()
    return [x, y, width, height]
  }
  return {
    primary: box(document.querySelector('main > header .btn.primary')),
    columns: Object.fromEntries(
      [...document.querySelectorAll('table[data-grid] th')].map((th) => [
        th.textContent.trim(),
        box(th),
      ]),
    ),
  }
}

const switchRatios = []
let moneyCells = 0
let prowPills = 0
let prowRows = 0
const prowLines = []
let targets = 0
let measured = 0
let toolbars = 0
let docks = 0
const covered = []
const layouts = new Map()
const browser = await chromium.launch()
for (const f of list) {
  const page = await browser.newPage({
    viewport: { width: f.w, height: f.h },
    deviceScaleFactor: f.dpr ?? 1,
  })
  const htmlPath = join(htmlDir, `${f.name}.html`)
  writeFileSync(htmlPath, f.html)
  await page.goto(pathToFileURL(htmlPath).href, { waitUntil: 'load' })
  await page.evaluate(() => document.fonts.ready)
  // Owner 2026-12-06: no child of a dialog, sheet or popover outside its padding box.
  const fit = await overlayFit(page)
  overlays += fit.inspected
  if (fit.offenders.length) fitBad.push(`${f.name}: ${fit.offenders.join('; ')}`)
  if (f.name === 'main-1440' || f.name === 'detail-1440')
    layouts.set(f.name, await page.evaluate(layoutSnapshot))
  const [nDocks, dockHit] = await page.evaluate(dockRule)
  docks += nDocks
  if (dockHit) covered.push(`${f.name}: ${dockHit}`)
  const [typed, cut] = await page.evaluate(typeRule)
  measured += typed
  if (cut.length) covered.push(`${f.name}: type / project cut: ${cut.slice(0, 3).join(', ')}`)
  const sw = await page.evaluate(switchRule)
  switchRatios.push(...sw)
  const low = sw.filter((x) => x < 3)
  if (low.length) covered.push(`${f.name}: off switch ${low.join(', ')}:1 (< 3, R4-16)`)
  const [nP, pBad] = await page.evaluate(prowPillRule)
  prowPills += nP
  if (pBad.length) covered.push(`${f.name}: pill: ${pBad.slice(0, 3).join('; ')}`)
  const [nL, lBad, lCount] = await page.evaluate(prowLinesRule)
  prowRows += nL
  if (nL) prowLines.push(`${f.name} ${JSON.stringify(lCount)}`)
  if (lBad.length) covered.push(`${f.name}: lines: ${lBad.slice(0, 3).join('; ')}`)
  const [nM, mBad] = await page.evaluate(moneyFitRule)
  moneyCells += nM
  if (mBad.length) covered.push(`${f.name}: money text cut: ${mBad.slice(0, 4).join('; ')}`)
  const coarse = f.w < 1024 || /touch/.test(f.name) || f.html.includes('class="device touch"')
  const [nT, small] = await page.evaluate(targetRule, coarse)
  targets += nT
  if (small.length)
    covered.push(`${f.name}: targets under ${coarse ? 44 : 24} px: ${small.slice(0, 4).join('; ')}`)
  const rows = await page.evaluate(toolbarRule)
  toolbars += rows.length
  const spill = rows.flat()
  if (spill.length)
    covered.push(`${f.name}: toolbar wraps or overflows at ${spill.join(', ')} (R3-09)`)
  const png = join(outDir, `${f.name}.png`)
  await page.screenshot({ path: png, fullPage: Boolean(f.full) })
  if (magick)
    execFileSync('magick', [png, '-strip', '-dither', 'None', '-colors', '256', `PNG8:${png}`])
  console.log(`${f.name}.png ${Math.round(statSync(png).size / 1024)} KB`)
  await page.close()
}
await browser.close()
let surviving = 0
if (layouts.size === 2) {
  const closed = layouts.get('main-1440')
  const open = layouts.get('detail-1440')
  const same = (a, b) => Math.abs(a - b) < 0.5
  if (!open.primary?.every((v, i) => same(v, closed.primary[i])))
    covered.push('detail-1440: the primary moved when the panel opened')
  if (!open.columns['Сума']) covered.push('detail-1440: the amount column left the table')
  for (const [label, col] of Object.entries(open.columns)) {
    if (
      !closed.columns[label] ||
      !same(col[0], closed.columns[label][0]) ||
      !same(col[2], closed.columns[label][2])
    )
      covered.push(`detail-1440: «${label}» moved or changed width`)
    else surviving++
  }
}
console.log(`panel: ${surviving} surviving tracks measured against the closed table`)
// Stale and duplicate frames (full runs only): every PNG on disk is a frame the generator draws, and
// no two PNGs are byte-identical — two ids drawing the same picture means one state is not drawn.
if (!filter) {
  const pngs = readdirSync(outDir).filter((n) => n.endsWith('.png'))
  const ids = new Set(all.map((f) => `${f.name}.png`))
  const stale = pngs.filter((n) => !ids.has(n))
  const byHash = new Map()
  for (const n of pngs) {
    const h = createHash('sha256')
      .update(readFileSync(join(outDir, n)))
      .digest('hex')
    byHash.set(h, [...(byHash.get(h) ?? []), n])
  }
  const dupes = [...byHash.values()].filter((g) => g.length > 1)
  console.log(
    `stale: ${pngs.length} PNGs on disk, ${stale.length} not drawn by the generator; duplicate-hash: ${byHash.size} distinct of ${pngs.length}, ${dupes.length} identical groups`,
  )
  if (stale.length) covered.push(`stale PNGs: ${stale.join(', ')}`)
  for (const g of dupes) covered.push(`byte-identical frames: ${g.join(' = ')}`)
}
console.log(`rendered ${list.length} frames${magick ? '' : ' (no magick: unquantised)'}`)
console.log(
  `${docks} dock spacers verified; type and project whole in ${measured} table rows; ${toolbars} toolbars in one row; ${targets} targets sized by pointer; ${moneyCells} table money cells whole; ${prowPills} DROP-row pills on the amount edge; ${switchRatios.length} rendered off switches, lowest ${switchRatios.length ? Math.min(...switchRatios) : 'n/a'}:1`,
)
console.log(`DROP rows: ${prowRows} measured, typical rows by line count: ${prowLines.join('; ')}`)
if (!filter && !prowRows) covered.push('no DROP row was measured: the lines assert did not look')
if (!filter && !prowPills)
  covered.push('no DROP-row pill was measured: the pill assert did not look')
if (covered.length)
  throw new Error(`layout checks failed (M21, r8 type, R3-09):\n- ${covered.join('\n- ')}`)
// Overlay fit: fail on any offender, and on a full run that inspected no overlay at all.
console.log(
  `overlay fit: ${overlays} overlays inspected, ${fitBad.length} frames with a child outside`,
)
if (fitBad.length) throw new Error(`overlay fit:\n- ${fitBad.join('\n- ')}`)
if (!filter && overlays === 0) throw new Error('overlay fit: no dialog, sheet or popover inspected')
