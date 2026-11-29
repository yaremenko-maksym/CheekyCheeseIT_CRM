// OD-3 / OD-4 (owner decisions 2026-11-29): the geometry check. CLS cannot see these shifts (they follow an input
// within 500 ms, research Q4), so the mockups are measured directly, the same way Task 0.15 measures code with
// Playwright boundingBox().
// Usage: node geometry.mjs [shell|primitives|all] [frame-name-filter]   (same env as measure.mjs)
// Checks:
//   tracks — in every [data-grid] container, each [data-track] of every [data-row] starts on the same x (a track
//            marked data-edge="end" ends on the same x); in a <table data-grid>, every body cell of a column does.
//   states — across the frames of one state group (GROUPS below), the header, the toolbar, the primary action and
//            the first column keep the same box (x, y, width, height; the first column: x only).
//   pair   — the skeleton frame and the loaded frame of a group draw the first rows at the same height and the
//            same track positions (OD-4: skeleton geometry = loaded geometry).
//   stack  — a button built by btnStack() is exactly as wide as its widest label (all labels in one grid cell);
//            a drawn keyboard `.kbd[data-h]` is exactly as tall as the constant the layout reserves (gpt F22).
// Self-test: a planted off-track row and a planted moved header must be caught, or the run exits 1.
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'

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
const [set = 'all', filter] = process.argv.slice(2)
const sets = set === 'all' ? ['shell', 'primitives'] : [set]
const mods = await Promise.all(sets.map((x) => import(pathToFileURL(join(here, `${x}.mjs`)).href)))
const frames = mods.flatMap((m) => m.frames()).filter((f) => !filter || f.name.includes(filter))

// A state group: frames of one screen in different states, and the parts that must not move.
const GROUPS = [
  {
    name: 'form-blur-error',
    match: /^od-form-(idle|error)-375$/,
    parts: { header: '.topbar', f3: '#f3', f4: '#f4' },
  },
  {
    name: 'finance-phone',
    match: /^od-state-.*-375$/,
    skeleton: 'od-state-loading-375',
    loaded: 'od-state-loaded-375',
    parts: {
      header: '.largetitle',
      toolbar: '[role=searchbox]',
      chips: '[role=button].row',
      primary: '.btn.primary',
      col1: '[data-grid] [data-track=lead]',
    },
  },
]

function measure(parts) {
  const T = 0.5
  const box = (el) => {
    const r = el.getBoundingClientRect()
    return { x: r.left, y: r.top, w: r.width, h: r.height, r: r.right }
  }
  const out = { tracks: [], parts: {}, rows: [], stack: [] }
  for (const g of document.querySelectorAll('[data-grid]')) {
    const rows = g.matches('table')
      ? [...g.querySelectorAll('tbody tr')]
      : [...g.querySelectorAll('[data-row]')]
    const seen = new Map()
    rows.forEach((row, ri) => {
      const ts = row.matches('tr')
        ? [...row.children].map((c, i) => [String(i), c, false])
        : [...row.querySelectorAll('[data-track]')].map((t) => [
            t.dataset.track,
            t,
            t.dataset.edge === 'end',
          ])
      for (const [k, t, end] of ts) {
        const b = box(t)
        if (!b.w && !b.h) continue
        const v = end ? b.r : b.x
        if (!seen.has(k)) seen.set(k, [v, ri])
        else if (Math.abs(seen.get(k)[0] - v) > T)
          out.tracks.push(
            `${k}: row ${ri} at ${v.toFixed(1)}, row ${seen.get(k)[1]} at ${seen.get(k)[0].toFixed(1)}`,
          )
      }
    })
    if (!out.rows.length)
      out.rows = rows.slice(0, 3).map((row) => ({
        h: box(row).h,
        th: row.querySelector('[data-track=title]')
          ? box(row.querySelector('[data-track=title]')).h
          : 0,
        t: Object.fromEntries(
          [...row.querySelectorAll('[data-track]')].map((t) => [
            t.dataset.track,
            t.dataset.edge === 'end' ? box(t).r : box(t).x,
          ]),
        ),
      }))
  }
  for (const [k, sel] of Object.entries(parts || {})) {
    const el = document.querySelector(sel)
    out.parts[k] = el ? box(el) : null
  }
  // gpt F22: a drawn keyboard is exactly as tall as the constant the layout reserves for it.
  for (const k of document.querySelectorAll('.kbd[data-h]')) {
    const hh = k.getBoundingClientRect().height
    if (Math.abs(hh - Number(k.dataset.h)) > T)
      out.stack.push(`keyboard ${hh.toFixed(1)} vs constant ${k.dataset.h}`)
  }
  for (const s of document.querySelectorAll('.stk')) {
    const w = s.getBoundingClientRect().width
    const widest = Math.max(...[...s.children].map((c) => c.getBoundingClientRect().width))
    if (Math.abs(w - widest) > T)
      out.stack.push(`stack ${w.toFixed(1)} vs widest label ${widest.toFixed(1)}`)
  }
  return out
}

const near = (a, b, keys) => keys.every((k) => Math.abs(a[k] - b[k]) <= 0.5)
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH })
async function run(html, w, h, parts) {
  const page = await browser.newPage({ viewport: { width: w, height: h } })
  await page.setContent(html, { waitUntil: 'load' })
  const r = await page.evaluate(measure, parts)
  await page.close()
  return r
}

// ---- self-test ---------------------------------------------------------------------------------------------
const plant = (dx) =>
  `<div data-grid><div data-row><span data-track="a" style="display:inline-block;width:40px">x</span></div><div data-row><span data-track="a" style="display:inline-block;width:40px;margin-left:${dx}px">y</span></div></div>`
const st1 = await run(plant(3), 200, 100)
const st2 = await run(plant(0), 200, 100)
const hA = await run('<h1 class="largetitle" style="margin-top:10px">A</h1>', 200, 100, {
  header: '.largetitle',
})
const hB = await run('<h1 class="largetitle" style="margin-top:14px">A</h1>', 200, 100, {
  header: '.largetitle',
})
const selfOk =
  st1.tracks.length === 1 &&
  st2.tracks.length === 0 &&
  !near(hA.parts.header, hB.parts.header, ['x', 'y', 'w', 'h'])
if (!selfOk) {
  console.log(
    'geometry: self-test FAILED (a planted offset was not caught, or a clean pair was flagged)',
  )
  await browser.close()
  process.exit(1)
}

// ---- the frames --------------------------------------------------------------------------------------------
const fails = []
const byName = new Map()
let nGrids = 0
for (const f of frames) {
  const g = GROUPS.find((x) => x.match.test(f.name))
  const r = await run(f.html, f.w, f.h, g?.parts)
  if (r.rows.length) nGrids++
  byName.set(f.name, r)
  for (const t of r.tracks) fails.push(['tracks', f.name, t])
  for (const t of r.stack) fails.push(['stack', f.name, t])
}
await browser.close()
let nGroups = 0
for (const g of GROUPS) {
  const names = [...byName.keys()].filter((n) => g.match.test(n))
  if (names.length < 2) continue
  nGroups++
  const base = byName.get(names[0])
  for (const n of names.slice(1))
    for (const [k, b] of Object.entries(byName.get(n).parts)) {
      const a = base.parts[k]
      if (!a || !b) {
        if (k !== 'col1' || !a !== !b)
          fails.push(['states', n, `${k}: missing in ${!a ? names[0] : n}`])
        continue
      }
      if (!near(a, b, k === 'col1' ? ['x'] : ['x', 'y', 'w', 'h']))
        fails.push([
          'states',
          n,
          `${k} moved vs ${names[0]}: ${JSON.stringify(a)} -> ${JSON.stringify(b)}`,
        ])
    }
  const sk = byName.get(g.skeleton)
  const ld = byName.get(g.loaded)
  if (sk && ld)
    sk.rows.forEach((row, i) => {
      const L = ld.rows[i]
      if (!L) return
      // A loaded title on two lines grows its row by one line (§12.0 clamp, research Q3); the skeleton draws the
      // one-line row, so the height is compared only where the loaded title is one line.
      if (L.th <= 30 && Math.abs(row.h - L.h) > 0.5)
        fails.push(['pair', g.skeleton, `row ${i} height ${row.h} vs loaded ${L.h}`])
      for (const [k, v] of Object.entries(row.t))
        if (k in L.t && Math.abs(v - L.t[k]) > 0.5)
          fails.push([
            'pair',
            g.skeleton,
            `row ${i} track ${k} at ${v.toFixed(1)} vs loaded ${L.t[k].toFixed(1)}`,
          ])
    })
}
for (const [k, f, t] of fails) console.log(`${k.padEnd(6)} ${f}  ${t}`)
const c = (k) => fails.filter((x) => x[0] === k).length
console.log(
  `geometry ${set}: ${frames.length} frames, ${nGrids} with a track grid, ${nGroups} state groups, self-test ok\n` +
    `  tracks ${c('tracks')}, states ${c('states')}, pair ${c('pair')}, stack ${c('stack')}`,
)
process.exitCode = fails.length || !nGrids ? 1 : 0
