// OD-1 / OD-2 (owner decisions 2026-11-29): the UI-text lint.
// Usage: node uitext.mjs <shell|primitives|all> [frame-name-filter]   (same env as measure.mjs)
// Fails on, in any rendered UI text node or accessible name (aria-label, aria-description, aria-valuetext,
// title, alt, placeholder) of any frame:
//   dot    — the middle dot «·» (U+00B7) used anywhere (OD-1: no dot separators in product UI text);
//   dash   — «—» (U+2014) or «–» (U+2013) anywhere; «–» passes only as the whole text of a range() data cell (owner A2 2026-11-29);
//   empty  — a text node or a table / value cell that is only «—», «–» or «-» (an empty value is said in words).
// Allowed (OD-2): the minus U+2212 («−1 200,00 USD») and a hyphen inside a word («HR-скринінг»).
// Exempt, as in strings.mjs: drawn OS chrome (.status, .kbd, .kbar, .homebar) and [data-note] annotations,
// which are documentation drawn beside the UI, not UI text.
// The detector is self-tested before any frame is read: a planted offender must be caught and an allowed form
// must pass, or the run exits 1 (a lint that cannot fail is falsely green).
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'
import { RANGE_RE } from './uirules.mjs'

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

import { offences } from './uitext-rules.mjs'
export { offences }

// ---- self-test (negative and positive cases) --------------------------------------------------------------
const MUST_FAIL = [
  '14:20 · Витрата · Проєкт «Альфа»',
  'Профіль · Адміністратор',
  'Олег Ткач та команда «Альфа» — пов’язана пара',
  'Ставка – 20%',
  '—',
  '-',
]
const MUST_PASS = ['−1 200,00 USD', 'HR-скринінг', 'з 9 до 17', 'Не вказано', 'Профіль']
// The range exception holds only inside a range cell, and only for number–number / date–date.
MUST_FAIL.push('9–17', 'Червень – листопад')
const CELL_PASS = ['1–15 листопада', '10:00–12:00', '01.11–15.11']
const CELL_FAIL = ['1 – 15', 'пн–пт', 'Сума — 15', '1–15 · USD']
const selfFail = [
  ...MUST_FAIL.filter((s) => !offences(s).length).map((s) => `not caught «${s}»`),
  ...MUST_PASS.filter((s) => offences(s).length).map((s) => `false hit «${s}»`),
  ...CELL_PASS.filter((s) => offences(s, { rangeCell: true }).length).map(
    (s) => `false hit in cell «${s}»`,
  ),
  ...CELL_FAIL.filter((s) => !offences(s, { rangeCell: true }).length).map(
    (s) => `not caught in cell «${s}»`,
  ),
]
if (selfFail.length) {
  for (const l of selfFail) console.log(`self-test ${l}`)
  console.log(`uitext: self-test FAILED (${selfFail.length})`)
  process.exit(1)
}

// ---- the frames ------------------------------------------------------------------------------------------
const [set = 'all', filter] = process.argv.slice(2)
const sets = set === 'all' ? ['shell', 'primitives'] : [set]
const { chromium } = await import(pathToFileURL(PW).href)
const mods = await Promise.all(sets.map((x) => import(pathToFileURL(join(here, `${x}.mjs`)).href)))
const frames = mods.flatMap((m) => m.frames()).filter((f) => !filter || f.name.includes(filter))
if (!frames.length) {
  console.log(`uitext: no frames match ${set}${filter ? ` / ${filter}` : ''}`)
  process.exit(1)
}

// R10-01 (r10): the captions drawn beside the UI ([data-note], board titles and captions, label notes) are read too:
// they are documentation, so the empty-value rule does not apply, but no «·» or dash may stand in them either.
function captions() {
  const out = []
  for (const el of document.querySelectorAll(
    '[data-note], .board > h2, .board .cap, .label-note',
  )) {
    if (el.closest('.status,.kbd,.kbar,.homebar')) continue
    const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    for (let n = walk.nextNode(); n; n = walk.nextNode())
      if (n.textContent.trim()) out.push(n.textContent)
  }
  return out
}
function collect() {
  const OS = '.status,.kbd,.kbar,.homebar,[data-note],.board > h2,.board .cap,.label-note'
  const out = []
  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    const el = n.parentElement
    if (!el || el.closest(OS) || /^(STYLE|SCRIPT)$/i.test(el.tagName)) continue
    if (n.textContent.trim())
      out.push([el.closest('[data-range]') ? 'range' : 'text', n.textContent])
  }
  const ATTR = ['aria-label', 'aria-description', 'aria-valuetext', 'title', 'alt', 'placeholder']
  for (const el of document.querySelectorAll(ATTR.map((a) => `[${a}]`).join(','))) {
    if (el.closest(OS)) continue
    for (const a of ATTR) if (el.hasAttribute(a)) out.push([a, el.getAttribute(a)])
  }
  return out
}

// OD-7 (owner 2026-11-29): no data is cut. `cut` = an element with its own text whose box ends it with an ellipsis
// (text-overflow) or a line clamp that hides lines, outside `.freetext` (user-authored free text, the one clamp);
// `cut` also = a hard «…» inside a word or between data («receipt-offi…-nov.jpg»), not the trailing «…» of a
// pending label or a menu item that opens a dialog («Зберігаємо…», «Видалити…»).
function od7() {
  const OS = '.status,.kbd,.kbar,.homebar,[data-note],.board > h2,.board .cap,.label-note'
  const out = []
  for (const el of document.querySelectorAll('body *')) {
    if (el.closest(OS) || el.closest('.freetext')) continue
    const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())
    if (!own) continue
    const cs = getComputedStyle(el)
    const t = el.textContent.replace(/\s+/g, ' ').trim()
    if (cs.textOverflow === 'ellipsis' && el.scrollWidth > el.clientWidth + 1)
      out.push(['cut', `ellipsis «${t.slice(0, 60)}»`])
    if (
      cs.webkitLineClamp &&
      cs.webkitLineClamp !== 'none' &&
      el.scrollHeight > el.clientHeight + 1
    )
      out.push(['cut', `clamp «${t.slice(0, 60)}»`])
    for (const n of el.childNodes)
      if (n.nodeType === 3 && /…(?=[^\s.,:;)»])/.test(n.textContent))
        out.push(['cut', `hard «…» «${n.textContent.trim().slice(0, 60)}»`])
  }
  return out
}
// OD-7 owner clarification (2026-11-29): CONTROLS never wrap and never truncate. A button, segmented option, tab,
// tab-bar item, chip, status pill, filter chip or menu item renders its label on ONE line at full text. A row that
// is a button (a list row, a detail row) is data, not a control, and is skipped (it has tracks or a column inside).
function controls() {
  const OS = '.status,.kbd,.kbar,.homebar,[data-note],.board > h2,.board .cap,.label-note'
  const SEL =
    'button, a.btn, .btn, [role=button], [role=tab], [role=radio], [role=menuitem], [role=option], .tab, .pill, .chip'
  const out = []
  for (const c of document.querySelectorAll(SEL)) {
    if (
      c.closest(OS) ||
      c.matches('.lrow, [data-row], [data-file]') ||
      c.querySelector('.col, [data-track], .lrow, [data-file]')
    )
      continue
    const r = c.getBoundingClientRect()
    if (!r.width || !r.height || getComputedStyle(c).visibility === 'hidden') continue
    const label = (c.textContent || '').replace(/\s+/g, ' ').trim()
    if (!label) continue
    // A label wraps when ONE text run breaks over lines (a badge or a deliberate second line is another run).
    let lines = 1
    let run = ''
    const walk = document.createTreeWalker(c, NodeFilter.SHOW_TEXT)
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      if (!n.textContent.trim() || getComputedStyle(n.parentElement).visibility === 'hidden')
        continue
      const rg = document.createRange()
      rg.selectNodeContents(n)
      const tops = [...rg.getClientRects()]
        .filter((q) => q.width > 1)
        .map((q) => Math.round(q.top + q.height / 2))
      const k = [...new Set(tops)]
        .sort((a, b) => a - b)
        .filter((t, i, a) => !i || t - a[i - 1] > 4).length
      if (k > lines) {
        lines = k
        run = n.textContent.trim()
      }
    }
    if (lines > 1) out.push(['wrap', `«${run.slice(0, 50)}» ${lines} lines`])
    if (c.scrollWidth > c.clientWidth + 1 && getComputedStyle(c).overflow !== 'visible')
      out.push(['clip', `«${label.slice(0, 50)}» ${c.scrollWidth} > ${c.clientWidth}`])
  }
  return out
}
// self-test: a planted ellipsis cut and a planted mid-word «…» must be caught.
{
  const { chromium: ch } = await import(pathToFileURL(PW).href)
  const b = await ch.launch({ executablePath: process.env.CHROMIUM_PATH })
  const pg = await b.newPage({ viewport: { width: 200, height: 100 } })
  await pg.setContent(
    '<div style="width:60px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">Інфраструктура компанії</div><span>receipt-offi…-nov.jpg</span><span>Зберігаємо…</span>',
  )
  const r = await pg.evaluate(od7)
  await pg.setContent(
    '<button style="width:60px;font:16px Inter">Скинути фільтри</button><button>Так</button>',
  )
  const rc = await pg.evaluate(controls)
  await b.close()
  if (rc.length !== 1) {
    console.log(`uitext: control self-test FAILED (${rc.length} of 1 planted wrap caught)`)
    process.exit(1)
  }
  if (r.length !== 2) {
    console.log(`uitext: OD-7 self-test FAILED (${r.length} of 2 planted cuts caught)`)
    process.exit(1)
  }
}

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH })
const hits = [] // [frame, kind, where, text]
let nRead = 0
let nCaps = 0
for (const f of frames) {
  const page = await browser.newPage({ viewport: { width: f.w, height: f.h } })
  await page.setContent(f.html, { waitUntil: 'load' })
  for (const [where, text] of await page.evaluate(collect)) {
    nRead++
    for (const k of offences(text, { rangeCell: where === 'range' }))
      hits.push([f.name, k, where, text.replace(/\s+/g, ' ').trim()])
  }
  for (const t of await page.evaluate(captions)) {
    nCaps++
    for (const k of offences(t).filter((x) => x !== 'empty'))
      hits.push([f.name, k, 'caption', t.replace(/\s+/g, ' ').trim()])
  }
  for (const [k, t] of await page.evaluate(od7)) hits.push([f.name, k, 'od-7', t])
  for (const [k, t] of await page.evaluate(controls)) hits.push([f.name, k, 'control', t])
  await page.close()
}
await browser.close()
for (const [fr, k, w, t] of hits) console.log(`${k.padEnd(5)} ${fr}  ${w}  «${t.slice(0, 90)}»`)
const by = (k) => hits.filter((h) => h[1] === k).length
console.log(
  `uitext ${set}: ${frames.length} frames, ${nRead} text nodes and names read, ${nCaps} caption runs, self-test ${MUST_FAIL.length + MUST_PASS.length + CELL_PASS.length + CELL_FAIL.length} cases ok\n` +
    `  dot ${by('dot')}, dash ${by('dash')}, empty ${by('empty')}, OD-7 cut ${by('cut')}, control wrap ${by('wrap')}, control clip ${by('clip')}, frames with a hit ${new Set(hits.map((h) => h[0])).size}`,
)
process.exitCode = hits.length || !nRead ? 1 : 0
