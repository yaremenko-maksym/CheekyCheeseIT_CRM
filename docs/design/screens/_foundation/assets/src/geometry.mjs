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
  // R10-13: after a pull settles, the toolbar is where it was before the pull
  {
    name: 'ptr-settled',
    match: /^ptr-(rest|done)-375$/,
    parts: { header: '.largetitle', toolbar: '[role=searchbox]', chips: '[role=button].row' },
  },
  {
    name: 'banner-768',
    match: /^banner-(stack|off)-768$/,
    parts: { header: 'section .t-title', toolbar: '[role=searchbox]', chips: '[role=button].row' },
  },
  {
    name: 'banner-1440',
    match: /^banner-(stack|off)-1440$/,
    parts: { header: 'main > header', toolbar: '.dsearch' },
  },
  {
    // R10-02: a currency switch moves nothing on the money sheet
    name: 'sheet-currency',
    match: /^(od-sheet-usd-375|form-receipt-usdt-empty-375)$/,
    parts: {
      header: '.sheet .sheethead',
      kind: '[data-fgroup][aria-label="Вид"]',
      amount: '#amt',
      receipt: '[data-fgroup][aria-label="Чек"]',
      details: '[data-fgroup][aria-label="Деталі"]',
    },
  },
  {
    // R11-02: a USD file and a USDT file leave the sheet top where it is
    name: 'sheet-receipt-file',
    match: /^(od-sheet-file-375|form-receipt-usdt-file-375)$/,
    xyw: ['receipt'],
    parts: {
      header: '.sheet .sheethead',
      kind: '[data-fgroup][aria-label="Вид"]',
      amount: '#amt',
      receipt: '[data-fgroup][aria-label="Чек"]',
    },
  },
  {
    // R11-02: an invalid USDT link moves nothing above it
    name: 'sheet-receipt-usdt',
    match: /^(form-receipt-usdt-empty-375|form-receipt-usdt-375)$/,
    xyw: ['receipt'],
    parts: {
      header: '.sheet .sheethead',
      kind: '[data-fgroup][aria-label="Вид"]',
      amount: '#amt',
      receipt: '[data-fgroup][aria-label="Чек"]',
    },
  },
  {
    // R11-02: a failed upload moves nothing above it (R12-05: measured from the sheet top; the draft chrome differs)
    name: 'sheet-receipt-done',
    match: /^(od-sheet-done-375|form-receipt-failed-375)$/,
    xyw: ['receipt'],
    parts: {
      _rel: '.sheet',
      header: '.sheet .sheethead',
      kind: '[data-fgroup][aria-label="Вид"]',
      amount: '#amt',
      receipt: '[data-fgroup][aria-label="Чек"]',
    },
  },
  {
    // R11-06: the «Шукати далі» states keep the toolbar and the dock where the results screen has them
    name: 'search-paged',
    match: /^search-paged(-pending|-appended|-exhausted)?-375$/,
    parts: { toolbar: '[role=searchbox]', dock: '.dock' },
  },
  {
    // R9-08: a banner enters and leaves only at its slot under the toolbar; the title and the toolbar stay.
    name: 'banner-entry',
    match: /^(tabbar-admin-375|state-offline-375|banner-stack-375)$/,
    parts: { header: '.largetitle', toolbar: '[role=searchbox]', chips: '[role=button].row' },
  },
  {
    name: 'notifications-sheet',
    match: /^notifications-(loading|error|empty)-375$|^notifications-375$/,
    parts: { header: '.sheet .sheethead', footer: '.sheet > div:last-child' },
  },
  {
    name: 'form-blur-error',
    match: /^od-form-(idle|error)-375$/,
    parts: { header: '.topbar', f4: '#f4', f5: '#f5', f6: '#f6' },
  },
  // r10 (R9-04 / R9-05): one state group per class, all six states, compared by x, y, width and height (col1: x, y).
  {
    name: 'finance-phone',
    match: /^(tabbar-admin-375|state-(loading|empty|error|filtered|firstrun)-375)$/,
    skeleton: 'state-loading-375',
    loaded: 'tabbar-admin-375',
    parts: {
      header: '.largetitle',
      toolbar: '[role=searchbox]',
      chips: '[role=button].row',
      primary: '.btn.primary',
      col1: '[data-grid] [data-track=title]',
    },
  },
  {
    name: 'finance-tablet',
    match: /^(tablet-rail-768|skeleton-768|state-(empty|error|filtered|firstrun)-768)$/,
    skeleton: 'skeleton-768',
    loaded: 'tablet-rail-768',
    parts: {
      header: 'section .t-title',
      toolbar: '[role=searchbox]',
      chips: '[role=button].row',
      primary: 'nav [aria-haspopup]',
      col1: '[data-grid] [data-track=title]',
    },
  },
  {
    name: 'finance-desktop',
    match: /^(desktop-sidebar-1440|skeleton-1440|state-(empty|error|filtered|firstrun)-1440)$/,
    skeleton: 'skeleton-1440',
    loaded: 'desktop-sidebar-1440',
    parts: {
      header: 'main > header',
      toolbar: '.dsearch',
      primary: 'header .btn.primary',
      col1: 'table[data-grid] tbody td:first-child',
    },
  },
]

function measure(parts) {
  const T = 0.5
  const box = (el) => {
    const r = el.getBoundingClientRect()
    return { x: r.left, y: r.top, w: r.width, h: r.height, r: r.right }
  }
  const out = {
    tracks: [],
    parts: {},
    rows: [],
    stack: [],
    covered: [],
    th: {},
    primary: null,
    prox: [],
    oneline: [],
    pill: [],
    lines: [],
    chips: [],
    centre: [],
    nCentre: 0,
  }
  // R12-01: a typical title is one line in a list row at every checked width (375, 1000, 1024, 1180, 1440).
  const PHONE = ['Зарплата, Розробник 4', 'Дмитро Лисенко', 'Надходження від клієнта', 'Невідомо']
  const WIDE = [...PHONE, 'Переказ на рахунок компанії']
  const DESK = [...WIDE, 'Підписка на дизайн-інструмент']
  const ONE = { 375: PHONE, 1000: WIDE, 1024: DESK, 1180: DESK, 1440: DESK }[innerWidth]
  if (ONE) {
    const NAMES = new Set(ONE)
    const tw = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
    for (let n = tw.nextNode(); n; n = tw.nextNode()) {
      if (!NAMES.has(n.data.trim())) continue
      if (!n.parentElement.closest('[data-row], tr, [role=option], [role=menuitem]')) continue
      const rg = document.createRange()
      rg.selectNodeContents(n)
      const rects = [...rg.getClientRects()].filter((q) => q.width > 0)
      const tops = new Set(rects.map((q) => Math.round(q.top / 4)))
      if (tops.size > 1) out.oneline.push(`«${n.data.trim()}» on ${tops.size} lines`)
    }
  }
  // Owner look 2026-11-30 (item 2): in a list row the status pill ends on the amount's END edge (one right edge per
  // list), and a row with a status stays on two lines: the project shares line 2 with the type (from 375 up).
  for (const row of document.querySelectorAll('.txn[data-row]')) {
    const pill = row.querySelector('[data-slot=status]')
    const amt = row.querySelector('[data-track=amount]')
    if (!pill || !amt || !pill.getBoundingClientRect().width) continue
    const d = pill.getBoundingClientRect().right - amt.getBoundingClientRect().right
    out.nPills = (out.nPills || 0) + 1
    if (Math.abs(d) > 0.5)
      out.pill.push(`«${pill.textContent.trim()}» ends ${d.toFixed(1)} px off the amount edge`)
    const typ = row.querySelector('.typ')
    const proj = row.querySelector('.proj')
    // typical = type + one project; a search row also carries the date (data-items 2) and may wrap (OD-7)
    if (innerWidth >= 375 && typ && proj && proj.dataset.items === '1') {
      const dy = proj.getBoundingClientRect().top - typ.getBoundingClientRect().top
      if (Math.abs(dy) > 2)
        out.lines.push(
          `«${proj.textContent.trim()}» drops to a third line beside «${pill.textContent.trim()}»`,
        )
    }
  }
  // Owner follow-up 2026-11-30 (title-centre): a phone top-bar title is centred on the BAR, not on the space left
  // beside a one-sided slot; its text centre equals the bar's centre within 1 px, with or without back / actions.
  if (innerWidth < 640)
    for (const t of document.querySelectorAll('.topbar .title')) {
      const bar = t.closest('.topbar').getBoundingClientRect()
      if (!t.textContent.trim() || !bar.width || getComputedStyle(t).textAlign !== 'center')
        continue
      const rg = document.createRange()
      rg.selectNodeContents(t)
      const r = rg.getBoundingClientRect()
      if (!r.width) continue
      out.nCentre++
      const d = (r.left + r.right) / 2 - (bar.left + bar.right) / 2
      if (Math.abs(d) > 1)
        out.centre.push(`«${t.textContent.trim()}» centre ${d.toFixed(1)} px off the bar centre`)
    }
  // Owner look 2026-11-30 (item 4): data chips in a row sit on ONE line and nothing is clipped (the rest is a «+N»
  // chip); in a [data-uniform] list every row has one height.
  for (const c of document.querySelectorAll('[data-chips]')) {
    const kids = [...c.children].filter((k) => k.getBoundingClientRect().width)
    // centres, not tops: the «+N» chip sits in a 44 px target around its 24 px pill
    const mid = (k) =>
      Math.round((k.getBoundingClientRect().top + k.getBoundingClientRect().bottom) / 2)
    if (new Set(kids.map(mid)).size > 1) out.chips.push('data chips wrap to a second line')
    const cr = c.getBoundingClientRect()
    if (kids.some((k) => k.getBoundingClientRect().right > cr.right + 0.5))
      out.chips.push('a data chip is clipped at the track edge')
  }
  for (const g of document.querySelectorAll('[data-uniform]')) {
    const hs = new Set(
      [...g.querySelectorAll(':scope > [data-row]')].map((r) =>
        Math.round(r.getBoundingClientRect().height),
      ),
    )
    if (hs.size > 1)
      out.chips.push(`rows of one list have ${hs.size} heights (${[...hs].join(', ')})`)
  }
  // r10 (owner 2026-11-29, OD-3 proximity): in every form ([data-form]) the gap between consecutive groups
  // ([data-fgroup]) is at least twice the largest gap between consecutive elements inside a group.
  for (const f of document.querySelectorAll('[data-form]')) {
    const groups = [...f.children].filter(
      (c) => c.matches('[data-fgroup]') && c.getBoundingClientRect().height,
    )
    if (groups.length < 2) continue
    let intra = 0
    for (const g of groups) {
      const kids = [...g.children].filter((c) => c.getBoundingClientRect().height > 0)
      for (let i = 1; i < kids.length; i++)
        intra = Math.max(
          intra,
          kids[i].getBoundingClientRect().top - kids[i - 1].getBoundingClientRect().bottom,
        )
    }
    let inter = Infinity
    for (let i = 1; i < groups.length; i++)
      inter = Math.min(
        inter,
        groups[i].getBoundingClientRect().top - groups[i - 1].getBoundingClientRect().bottom,
      )
    if (inter < 2 * intra - 0.5)
      out.prox.push(`group gap ${inter.toFixed(1)} < 2 × inside gap ${intra.toFixed(1)}`)
    out.nForms = (out.nForms || 0) + 1
  }
  // r10 (R9-06): the table's column headers and the page primary, for the panel-open pair
  for (const th of document.querySelectorAll('table[data-grid] thead th')) {
    const t = th.textContent.trim()
    if (t && t !== 'Дії') out.th[t] = box(th).x // «Дії» is the sr-only kebab header
  }
  const pr = document.querySelector('main > header .btn.primary')
  if (pr) out.primary = box(pr)
  // r10 (R9-01): one template per LIST, not per card: rows are compared across every section of the same list
  // (the nearest [data-list], else the scroll container), by x AND width for every track that is a cell of the
  // row, and by the right edge for a trailing value ([data-edge=end]).
  const lists = new Map()
  for (const g of document.querySelectorAll('[data-grid]')) {
    const key =
      g.closest('[data-list]') || g.parentElement.closest('.content, section, main, .device') || g
    const rows = g.matches('table')
      ? [...g.querySelectorAll('tbody tr')].filter(
          (r) => ![...r.children].some((c) => c.colSpan > 1),
        )
      : [...g.querySelectorAll('[data-row]')]
    if (!lists.has(key)) lists.set(key, [])
    lists.get(key).push(...rows)
  }
  for (const rows of lists.values()) {
    const seen = new Map()
    rows.forEach((row, ri) => {
      const ts = row.matches('tr')
        ? [...row.children].map((c, i) => [String(i), c, false, true])
        : [...row.querySelectorAll('[data-track]')].map((t) => [
            t.dataset.track,
            t,
            t.dataset.edge === 'end',
            // R12-01: a txn row's title and amount are content-sized per row (max-content amount), so only
            // their x / trailing edge is a track; widths are compared for table cells.
            t.parentElement === row && !row.classList.contains('txn'),
          ])
      for (const [k, t, end, cell] of ts) {
        const b = box(t)
        if (!b.w && !b.h) continue
        const v = end ? b.r : b.x
        const key = `${row.className.split(' ').includes('txn') ? 'txn' : 'row'}:${k}`
        if (!seen.has(key)) seen.set(key, [v, b.w, ri, cell])
        else {
          const [v0, w0, r0] = seen.get(key)
          if (Math.abs(v0 - v) > T)
            out.tracks.push(`${k}: row ${ri} at ${v.toFixed(1)}, row ${r0} at ${v0.toFixed(1)}`)
          else if (cell && Math.abs(w0 - b.w) > T)
            out.tracks.push(
              `${k}: row ${ri} width ${b.w.toFixed(1)}, row ${r0} width ${w0.toFixed(1)}`,
            )
        }
        // trailing-edge assert: a trailing value never runs past its own box (the amount into the time track)
        if (end && t.scrollWidth > t.clientWidth + 1 && t.clientWidth)
          out.tracks.push(
            `${k}: row ${ri} overflows its track (${t.scrollWidth} > ${t.clientWidth})`,
          )
      }
    })
    if (!out.rows.length)
      // R12-01: the pair compares through the first wrapped row, so the first wrapped fixture is always in it.
      out.rows = rows
        .slice(
          0,
          Math.max(
            5,
            rows.findIndex((row) => {
              const t = row.querySelector('[data-track=title]')
              return t && box(t).h > 30
            }) + 1,
          ),
        )
        .map((row) => ({
          h: box(row).h,
          y: box(row).y,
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
  // r10 (R9-09): covered actions. No button / link / role=button of the page content has its centre under a
  // floating layer ([data-float], .fab, .toast) as the frame is drawn.
  for (const c of document.querySelectorAll(
    '.content button, .content a, .content [role=button]',
  )) {
    if (c.closest('[data-float], .fab, .toast')) continue
    const r = c.getBoundingClientRect()
    if (!r.width || !r.height) continue
    const cx = r.left + r.width / 2
    const cy = r.top + r.height / 2
    if (cx < 0 || cy < 0 || cx > innerWidth || cy > innerHeight) continue
    // a control clipped out of its scrollport is not on screen, so nothing covers it (as in measure.mjs `hit`)
    let clipped = false
    for (let a = c.parentElement; a && a !== document.body; a = a.parentElement) {
      if (getComputedStyle(a).overflow === 'visible') continue
      const q = a.getBoundingClientRect()
      if (cx < q.left || cx > q.right || cy < q.top || cy > q.bottom) clipped = true
    }
    if (clipped) continue
    const top = document.elementFromPoint(cx, cy)
    const f = top && top.closest('[data-float], .fab, .toast')
    if (f && !c.contains(top))
      out.covered.push(
        `«${(c.getAttribute('aria-label') || c.textContent).trim().slice(0, 40)}» under ${f.className || f.tagName}`,
      )
  }
  // R12-05: `_rel` measures every part from that element's top (the sheet), for states whose chrome differs.
  const rel = parts && parts._rel ? document.querySelector(parts._rel) : null
  const dy = rel ? box(rel).y : 0
  for (const [k, sel] of Object.entries(parts || {})) {
    if (k.startsWith('_')) continue
    const el = document.querySelector(sel)
    out.parts[k] = el ? { ...box(el), y: box(el).y - dy } : null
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
  await page.setContent(html, { waitUntil: 'networkidle' })
  await page.evaluate(() => document.fonts.ready) // a box measured before Inter loads is a fallback-font box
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
const cov = await run(
  '<div class="content" style="height:200px;overflow:hidden"><button style="margin-top:20px">Відкрити</button></div><div data-float style="position:absolute;left:0;top:10px;width:200px;height:50px;background:#000"></div>',
  200,
  220,
)
const one = await run('<div data-row style="width:60px">Дмитро Лисенко</div>', 375, 100)
const chp = await run(
  '<div data-uniform><div data-row style="height:40px"></div><div data-row style="height:60px"></div></div><div data-chips style="display:flex;flex-wrap:wrap;width:60px"><span style="width:50px">a</span><span style="width:50px">b</span></div>',
  375,
  200,
)
const tc = await run(
  '<div class="topbar" style="display:flex;width:375px"><div style="width:44px"></div><div class="title" style="flex:1;text-align:center">ListRow</div></div>',
  375,
  100,
)
const pl = await run(
  '<div class="txn" data-row style="width:200px"><span data-track="amount" style="display:block;width:200px">1</span><span class="typ">Тип</span><span class="proj" data-items="1" style="display:block">Бета</span><span data-slot="status" style="display:inline-block;width:40px">x</span></div>',
  375,
  100,
)
const selfOk =
  one.oneline.length === 1 &&
  pl.pill.length === 1 &&
  chp.chips.length === 2 &&
  tc.centre.length === 1 &&
  pl.lines.length === 1 &&
  cov.covered.length === 1 &&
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
let nForms = 0
let nPills = 0
let nCentre = 0
for (const f of frames) {
  // a frame may belong to several groups (a state group and the banner group): measure every part any of them names
  const parts = Object.assign({}, ...GROUPS.filter((x) => x.match.test(f.name)).map((x) => x.parts))
  const r = await run(f.html, f.w, f.h, parts)
  if (r.rows.length) nGrids++
  byName.set(f.name, r)
  for (const t of r.tracks) fails.push(['tracks', f.name, t])
  for (const t of r.stack) fails.push(['stack', f.name, t])
  for (const t of r.covered) fails.push(['covered', f.name, t])
  for (const t of r.oneline) fails.push(['oneline', f.name, t])
  for (const t of r.pill) fails.push(['pill', f.name, t])
  for (const t of r.lines) fails.push(['lines', f.name, t])
  for (const t of r.chips) fails.push(['chips', f.name, t])
  for (const t of r.centre) fails.push(['title-centre', f.name, t])
  nCentre += r.nCentre
  nPills += r.nPills || 0
  for (const t of r.prox) fails.push(['proximity', f.name, t])
  nForms += r.nForms || 0
}
await browser.close()
let nGroups = 0
for (const g of GROUPS) {
  const names = [...byName.keys()].filter((n) => g.match.test(n))
  if (names.length < 2) continue
  nGroups++
  const base = byName.get(names[0])
  for (const n of names.slice(1))
    for (const k of Object.keys(g.parts).filter((x) => !x.startsWith('_'))) {
      const b = byName.get(n).parts[k]
      const a = base.parts[k]
      if (!a || !b) {
        if (k !== 'col1' || !a !== !b)
          fails.push(['states', n, `${k}: missing in ${!a ? names[0] : n}`])
        continue
      }
      if (
        !near(
          a,
          b,
          k === 'col1' ? ['x', 'y'] : g.xyw?.includes(k) ? ['x', 'y', 'w'] : ['x', 'y', 'w', 'h'],
        )
      )
        fails.push([
          'states',
          n,
          `${k} moved vs ${names[0]}: ${JSON.stringify(a)} -> ${JSON.stringify(b)}`,
        ])
    }
  const sk = byName.get(g.skeleton)
  const ld = byName.get(g.loaded)
  let grown = false
  if (sk && ld)
    sk.rows.forEach((row, i) => {
      const L = ld.rows[i]
      if (!L) return
      // A loaded title on two lines grows its row by one line (§12.0 clamp, research Q3); the skeleton draws the
      // one-line row, so the height is compared only where the loaded title is one line.
      if (L.th <= 30 && Math.abs(row.h - L.h) > 0.5)
        fails.push(['pair', g.skeleton, `row ${i} height ${row.h} vs loaded ${L.h}`])
      // r10 (R9-05): the skeleton row starts at the loaded row's y; a loaded row may be taller only by its own
      // wrapped title (OD-7, the one moment a row may change height), so y is compared for row 0 and the
      // height wherever the loaded title is one line.
      // R12-01: y is compared for every row up to and including the first wrapped loaded row.
      if (!grown && Math.abs(row.y - L.y) > 0.5)
        fails.push(['pair', g.skeleton, `row ${i} y ${row.y} vs loaded ${L.y}`])
      if (L.th > 30) grown = true
      for (const [k, v] of Object.entries(row.t))
        if (k in L.t && Math.abs(v - L.t[k]) > 0.5)
          fails.push([
            'pair',
            g.skeleton,
            `row ${i} track ${k} at ${v.toFixed(1)} vs loaded ${L.t[k].toFixed(1)}`,
          ])
    })
}
// r10 (R9-06, owner option b): closed vs open side panel. Every column that survives keeps its x, the dropped
// columns are exactly the right-most ones in DROP_ORDER, and the page primary keeps its box.
const PANEL_PAIRS = [
  ['desktop-sidebar-1440', 'detail-panel-1440'],
  ['desktop-sidebar-1440', 'od-grid-1440-panel'],
]
let nPanel = 0
for (const [a, b] of PANEL_PAIRS) {
  const A = byName.get(a)
  const B = byName.get(b)
  if (!A || !B) continue
  nPanel++
  const kept = Object.keys(B.th)
  if (!kept.length) fails.push(['panel', b, 'no table header read'])
  for (const k of kept)
    if (!(k in A.th) || Math.abs(A.th[k] - B.th[k]) > 0.5)
      fails.push([
        'panel',
        b,
        `column «${k}» at ${B.th[k]?.toFixed(1)} vs ${A.th[k]?.toFixed(1)} closed`,
      ])
  const dropped = Object.keys(A.th).filter((k) => !kept.includes(k))
  const order = ['Проєкт', 'Тип', 'Чек']
  const want = order.slice(0, dropped.length)
  if (dropped.length !== want.length || dropped.some((d) => !want.includes(d)))
    fails.push([
      'panel',
      b,
      `dropped ${dropped.join(', ')} is not a prefix of ${order.join(' > ')}`,
    ])
  if (!A.primary || !B.primary || !near(A.primary, B.primary, ['x', 'y', 'w', 'h']))
    fails.push(['panel', b, 'the page primary moved'])
}
for (const [k, f, t] of fails) console.log(`${k.padEnd(6)} ${f}  ${t}`)
const c = (k) => fails.filter((x) => x[0] === k).length
console.log(
  `geometry ${set}: ${frames.length} frames, ${nGrids} with a track grid, ${nGroups} state groups, ${nPanel} panel pairs, ${nForms} forms, ${nPills} status pills, ${nCentre} centred phone titles, self-test ok\n` +
    `  tracks ${c('tracks')}, states ${c('states')}, pair ${c('pair')}, oneline ${c('oneline')}, stack ${c('stack')}, covered ${c('covered')}, panel ${c('panel')}, proximity ${c('proximity')}, pill ${c('pill')}, lines ${c('lines')}, chips ${c('chips')}, title-centre ${c('title-centre')}`,
)
process.exitCode = fails.length || !nGrids || (!filter && !nPanel) ? 1 : 0
