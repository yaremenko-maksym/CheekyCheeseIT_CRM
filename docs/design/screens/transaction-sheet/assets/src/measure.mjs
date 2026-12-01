// Ported from _foundation/assets/src/measure.mjs at 4b022c31f (task: screen refresh onto foundation v2).
// Usage here: node measure.mjs frames [filter]   — loads ./frames.mjs (this screen); env as render.mjs.
// Foundation council r1: measures the frames in a real browser instead of by eye.
// Usage: node measure.mjs <shell|primitives> [frame-name-filter]   (same env as render.mjs: PLAYWRIGHT_MODULE, CHROMIUM_PATH)
// Prints the offenders per frame, then one count line per check. Exit 1 when any check has an offender.
//
// Checks:
//   overflow — the page is wider than the viewport (nothing may scroll sideways; 320 is the hard case)
//   clip     — text cut by overflow:hidden WITHOUT an ellipsis (an ellipsis is a drawn, specified truncation)
//   pct      — a percentage («62%») cut by an ellipsis (F0-32: a percentage never truncates)
//   target   — under a coarse pointer, an interactive element whose box is under 44 × 44. r2 (R1-01): the set
//              now holds every `a`, `button`, `[role=…]`, the sidebar rows (`.srow`), section headers (`.shead`),
//              list rows (`.lrow`), table rows (`tr`) and any element a frame marks `.tgt`. A control inside a
//              row is measured too (only the old pill-in-pill nesting is skipped).
//   never    — a percentage («62%»), a time («14:20») or a signed amount cut by the box of the element that holds
//              it (an ellipsis OR a line clamp): found by the Range rects of the match, not by the element's size.
//   fab      — the «+» button covers a drawn amount (F0 FAB band, R1-04: rows never reflow for it).
//   clipy    — text cut vertically by overflow:hidden without a line clamp.
//   target+  — r3 (R2-28): a span / div that looks like a control (rounded, bordered or filled, one of a row of same-class siblings) is a target too
//   input    — under a coarse pointer, an input / textarea / input-looking control with text under 16 px
//   reach    — r5 (R4-01): a list drawn `[data-reach="N"]` must hold N `[data-dest]` rows, and every row must be
//              scrollable fully into view: inside its scroller's box, inside the viewport, above the home indicator.
//   reach    — r6 (R5-02): also every control of every bottom sheet (`.sheet`), scroller or not.
//   reach    — r8 (R7-03): a sheet row marked `[data-detent-row]` is fully visible at the initial detent, as drawn.
//   home     — r6 (R5-03): no interactive element painted inside the bottom safe area (`.device[data-safe-bottom]`)
//              in the frame as drawn (its initial scroll position).
//   band     — r7 (R6-04): no two text runs of different elements overlap inside the header band of a scrollport
//              (the top 160 px of every `.content`, clipped to its box): an outgoing large title must never paint
//              under the chips or the search. Found by the Range rects of each text node.
//   hit      — r7 (R6-29): a `data-hit="44"` control is measured by its extended hit box (44 × 44 around its centre,
//              or its own box when larger): that box must stay inside the viewport and must not overlap another
//              control's box (the extension is real only where nothing else claims the same point).
//              r8 (R7-11): a neighbour with `data-hit="44"` is compared by its extended box too (both hit boxes), so
//              two extensions that overlap between separated visuals fail. Proof: `node measure.mjs fixtures` must
//              report `hit 1` on `fixture-hit-overlap` (fixtures.mjs; never part of shell / primitives).
//   chart    — r8 (R7-02): no chart text (`svg[role=img] text`, a `[data-legend]` entry) straddles the tab bar's top edge
//              or sits under the FAB, in the frame as drawn.
//   panel    — r7 (R6-14): a full-height side panel (`aside[role=dialog]`) at the right edge is 400 px at 640–1023,
//              420 at 1024–1439 and 480 at ≥ 1440 (primitives-v2 §2 Side panel).
//   float    — r7 (R6-20): at >= 640 no interactive control (a row, its «…», a button) is painted under the floating
//              corner stack (`[data-float]`: the money pill, the saved pill) in the frame as drawn.
//   scrim    — r5 (R4-02): every `[role=alertdialog]` has a scrim (its previous sibling) and nothing but the dialog
//              paints above that scrim inside the scrim's box (a 16 px point grid, OS chrome exempt).
// Coarse = the frame draws a touch device (`.touch`, every phone and tablet frame) or its name is in COARSE.
// Exempt: drawn OS chrome (`.status`, `.kbd`, `.kbar`, `.homebar`: iOS's own, not ours), `[aria-hidden="true"]`
// subtrees, annotation captions (`[data-note]`), and elements that declare an extended hit area
// (`data-hit="44"`: the visual is smaller, the hit box is 44, as the spec says for text buttons in a header).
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
const [set, filter] = process.argv.slice(2)
const mod = await import(pathToFileURL(join(here, `${set}.mjs`)).href)
// Desktop-width frames drawn under a coarse pointer (iPad landscape). Everything else at ≥ 1024 is fine.
const COARSE = new Set([
  'shell-touch-1180',
  'shell-touch-collapsed-1180',
  'datepicker-popover-touch-1180',
  'desktop-cmdk-touch-1180',
  'desktop-shortcuts-touch-1180',
])
// Diagrams of scaled-down screens, not UI at 1:1: the target and input checks do not apply.
const DIAGRAM = new Set(['transition-storyboard'])

function probe(coarse) {
  const OS = '.status,.kbd,.kbar,.homebar,[aria-hidden="true"],[data-note],[inert]'
  const vis = (el) => {
    const r = el.getBoundingClientRect()
    const cs = getComputedStyle(el)
    return (
      r.width > 0 &&
      r.height > 0 &&
      cs.visibility !== 'hidden' &&
      cs.display !== 'none' &&
      Number(cs.opacity) > 0
    )
  }
  const name = (el) =>
    `${el.tagName.toLowerCase()}${el.getAttribute('role') ? `[${el.getAttribute('role')}]` : ''} "${(el.getAttribute('aria-label') || el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 36)}"`
  const out = {
    overflow: [],
    clip: [],
    clipy: [],
    pct: [],
    never: [],
    fab: [],
    target: [],
    input: [],
    reach: [],
    scrim: [],
    home: [],
    band: [],
    hit: [],
    chart: [],
    panel: [],
    float: [],
    sib: [],
  }
  for (const sc of document.querySelectorAll('[data-reach]')) {
    const rows = [...sc.querySelectorAll('[data-dest]')]
    const want = Number(sc.getAttribute('data-reach'))
    if (rows.length !== want) out.reach.push(`${rows.length} of ${want} destinations drawn`)
    const cs = getComputedStyle(sc)
    const scrolls = /auto|scroll/.test(cs.overflowY)
    const home = document.querySelector('.homebar')
    const floor = Math.min(innerHeight, home ? home.getBoundingClientRect().top : innerHeight)
    const keep = sc.scrollTop
    for (const el of rows) {
      if (scrolls) el.scrollIntoView({ block: 'nearest' })
      const r = el.getBoundingClientRect()
      const b = sc.getBoundingClientRect()
      if (r.top < b.top - 1 || r.bottom > b.bottom + 1 || r.bottom > floor + 1 || r.top < 0)
        out.reach.push(
          `"${el.getAttribute('data-dest')}" unreachable (${Math.round(r.top)}–${Math.round(r.bottom)}, box ${Math.round(b.top)}–${Math.round(b.bottom)}, floor ${Math.round(floor)})`,
        )
    }
    sc.scrollTop = keep
  }
  // r6 (R5-02): every bottom sheet (`.sheet`) is a reach list too: each control in it (rows, buttons, links) must
  // be scrollable fully into view — inside its scroller (or, with no scroller, inside the sheet), inside the
  // viewport and above the bottom safe area. A sheet that cuts its last row without a scroller fails here.
  const dev = document.querySelector('.device[data-safe-bottom]')
  const devBox = dev ? dev.getBoundingClientRect() : { bottom: innerHeight }
  const band =
    Math.min(innerHeight, devBox.bottom) - Number(dev?.getAttribute('data-safe-bottom') || 0)
  const CTL =
    'button,a,[role=button],[role=option],[role=menuitem],[role=switch],[role=radio],[role=checkbox],[role=link],.lrow'
  for (const sh of document.querySelectorAll('.sheet')) {
    if (!vis(sh)) continue
    const shb = sh.getBoundingClientRect()
    const scs = [...sh.querySelectorAll('*')].filter((e) =>
      /auto|scroll/.test(getComputedStyle(e).overflowY),
    )
    const keep = scs.map((e) => e.scrollTop)
    // r8 (R7-03): a row the spec keeps at the initial detent (`[data-detent-row]`) is fully visible as drawn, before
    // any scroll: inside its scroller, the sheet, the viewport and above the bottom safe area.
    for (const el of sh.querySelectorAll('[data-detent-row]')) {
      if (!vis(el)) continue
      const r = el.getBoundingClientRect()
      const sc = scs.filter((e) => e.contains(el)).pop()
      const b = sc ? sc.getBoundingClientRect() : shb
      if (
        r.top < b.top - 1 ||
        r.bottom > b.bottom + 1 ||
        r.bottom > band + 1 ||
        r.top < shb.top - 1
      )
        out.reach.push(
          `sheet ${name(el)} not above the fold at the initial detent (${Math.round(r.top)}–${Math.round(r.bottom)}, box ${Math.round(b.top)}–${Math.round(b.bottom)}, safe-area top ${Math.round(band)})`,
        )
    }
    for (const el of sh.querySelectorAll(CTL)) {
      if (el.closest(OS) || !vis(el) || (el.parentElement && el.parentElement.closest(CTL)))
        continue
      // the nearest scroller that holds the control (a keyboard-open form scrolls its own body)
      const sc = scs.filter((e) => e.contains(el)).pop()
      if (sc) el.scrollIntoView({ block: 'nearest' })
      const r = el.getBoundingClientRect()
      const b = sc ? sc.getBoundingClientRect() : shb
      // a drawn scroll offset (`[data-scrolled]`, a transform in place of scrollTop): a control above the box is
      // reached by scrolling back up, as it would be in a real scroller.
      const up = el.closest('[data-scrolled]') && r.top < b.top && r.bottom < band
      if (up) continue
      if (r.top < b.top - 1 || r.bottom > b.bottom + 1 || r.bottom > band + 1 || r.top < 0)
        out.reach.push(
          `sheet ${name(el)} unreachable (${Math.round(r.top)}–${Math.round(r.bottom)}, box ${Math.round(b.top)}–${Math.round(b.bottom)}, safe-area top ${Math.round(band)})`,
        )
    }
    scs.forEach((e, i) => (e.scrollTop = keep[i]))
  }
  // r6 (R5-03): nothing interactive is painted inside the bottom safe area (the home-indicator band) in the frame
  // as drawn — the initial scroll position, not only a scrolled-to-the-end state. Sampled on an 8 px grid.
  if (dev && band < devBox.bottom) {
    const hits = new Set()
    for (let y = band + 2; y < devBox.bottom - 1; y += 8)
      for (let x = 4; x < innerWidth; x += 8) {
        const hit = document.elementFromPoint(x, y)
        const c = hit && !hit.closest(OS) && hit.closest(CTL + ',[data-dest],.srow,.chip,.fab')
        if (c && !hits.has(c)) {
          hits.add(c)
          out.home.push(
            `${name(c)} painted in the home-indicator band (${Math.round(band)}–${Math.round(devBox.bottom)})`,
          )
        }
      }
  }
  for (const dlg of document.querySelectorAll('[role="alertdialog"]')) {
    const sc = dlg.previousElementSibling
    const sr = sc && sc.getBoundingClientRect()
    if (!sc || sr.width < innerWidth * 0.5) {
      out.scrim.push('alertdialog without a scrim sibling')
      continue
    }
    let bad = 0
    let first = ''
    for (let y = Math.max(0, sr.top) + 8; y < Math.min(innerHeight, sr.bottom); y += 16)
      for (let x = Math.max(0, sr.left) + 8; x < Math.min(innerWidth, sr.right); x += 16) {
        const hit = document.elementFromPoint(x, y)
        if (!hit || hit === sc || sc.contains(hit) || dlg.contains(hit) || hit.closest(OS)) continue
        bad++
        first ||= `${name(hit)} at ${Math.round(x)},${Math.round(y)}`
      }
    if (bad) out.scrim.push(`${bad} points above the alert scrim, first ${first}`)
  }
  let examined = 0
  const se = document.scrollingElement
  if (se.scrollWidth > innerWidth + 1) out.overflow.push(`page ${se.scrollWidth} > ${innerWidth}`)
  for (const el of document.querySelectorAll('body *')) {
    if (el.closest(OS) || !vis(el)) continue
    const cs = getComputedStyle(el)
    const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())
    // clientWidth ≤ 1 = a visually hidden (sr-only) node: not drawn, not clipped.
    if (
      own &&
      el.clientWidth > 1 &&
      el.scrollWidth > el.clientWidth + 1 &&
      /hidden|clip/.test(cs.overflowX)
    ) {
      if (cs.textOverflow === 'ellipsis') {
        if (/\d+\s?%/.test(el.textContent)) out.pct.push(name(el))
      } else out.clip.push(`${name(el)} ${el.scrollWidth}>${el.clientWidth}`)
    }
    if (own && el.clientHeight > 1 && /hidden|clip/.test(cs.overflowY)) {
      const clamp = cs.webkitLineClamp && cs.webkitLineClamp !== 'none'
      if (el.scrollHeight > el.clientHeight + 1 && !clamp)
        out.clipy.push(`${name(el)} ${el.scrollHeight}>${el.clientHeight}`)
    }
    // never-truncate tokens: a Range rect outside the holder's box means the token is cut.
    if (own && /hidden|clip/.test(cs.overflowX + cs.overflowY)) {
      const box = el.getBoundingClientRect()
      const NEVER = /[+−-]?\d[\d\s\u00a0\u202f]*,\d\d[\s\u00a0][A-Z]{3}|\d{1,3}\s?%|\d{1,2}:\d{2}/g
      for (const n of el.childNodes) {
        if (n.nodeType !== 3) continue
        for (const m of n.textContent.matchAll(NEVER)) {
          const rg = document.createRange()
          rg.setStart(n, m.index)
          rg.setEnd(n, m.index + m[0].length)
          const q = rg.getBoundingClientRect()
          if (q.width && (q.right > box.right + 1 || q.bottom > box.bottom + 1))
            out.never.push(`${name(el)} cut «${m[0].trim()}»`)
        }
      }
    }
  }
  // Screen port, council r5 (R5-04): `sib` — a signed amount, a percentage or a time painted under a
  // control that is not its own ancestor (a sibling button such as «Ще 1» or ✕ covering «−320,00 USD»).
  {
    const TOK = /[+−-]?\d[\d\s\u00a0\u202f]*,\d\d[\s\u00a0][A-Z]{3,4}|\d{1,3}\s?%|\d{1,2}:\d{2}/g
    const ctls = [...document.querySelectorAll('button,[role="button"]')].filter((c) => {
      const r = c.getBoundingClientRect()
      return r.width && r.height && getComputedStyle(c).visibility !== 'hidden'
    })
    const layer = (el) => {
      for (let e = el; e && e !== document.body; e = e.parentElement)
        if (/absolute|fixed/.test(getComputedStyle(e).position)) return e
      return null
    }
    const tw = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
    for (let n = tw.nextNode(); n; n = tw.nextNode()) {
      if (!n.parentElement || n.parentElement.closest('[aria-hidden="true"],.status,.kbd,.homebar'))
        continue
      for (const m of n.textContent.matchAll(TOK)) {
        const rg = document.createRange()
        rg.setStart(n, m.index)
        rg.setEnd(n, m.index + m[0].length)
        // text clipped away by its own scroll / clip box is not painted, so nothing can cover it
        const clips = []
        for (let e = n.parentElement; e && e !== document.body; e = e.parentElement)
          if (getComputedStyle(e).overflowY !== 'visible') clips.push(e.getBoundingClientRect())
        for (const q of rg.getClientRects()) {
          if (!q.width) continue
          if (clips.some((c) => q.bottom <= c.top + 1 || q.top >= c.bottom - 1)) continue
          const hit = ctls.find((c) => {
            if (c.contains(n)) return false
            // one layer only: list content scrolling under a floating pill or dock is allowed (R7-13)
            if (layer(c) !== layer(n.parentElement)) return false
            const b = c.getBoundingClientRect()
            const inter = Math.min(q.right, b.right) - Math.max(q.left, b.left)
            const v = Math.min(q.bottom, b.bottom) - Math.max(q.top, b.top)
            if (inter <= 1 || v <= 1) return false
            // painted above the text: a later or higher layer (the control is not under the text's own box)
            const top = document.elementFromPoint(
              Math.max(b.left, q.left) + 1,
              Math.max(b.top, q.top) + 1,
            )
            return top && c.contains(top)
          })
          if (hit) {
            out.sib.push(`«${m[0].trim()}» under ${name(hit)}`)
            break
          }
        }
      }
    }
  }
  const fab = document.querySelector('.fab')
  if (fab) {
    const f = fab.getBoundingClientRect()
    for (const a of document.querySelectorAll('.content .amount')) {
      const q = a.getBoundingClientRect()
      if (vis(a) && q.right > f.left && q.left < f.right && q.bottom > f.top && q.top < f.bottom)
        out.fab.push(`${name(a)} under the FAB`)
    }
  }
  if (coarse) {
    const I0 =
      'button,a[href],input,select,textarea,summary,[role=button],[role=option],[role=tab],[role=menuitem],[role=switch],[role=radio],[role=checkbox],[role=link]'
    // r2: the rows, headers and anything marked `.tgt` count as targets too, and `a` without an href.
    const I = `${I0},a,.srow,.shead,.lrow,tbody tr,.tgt,.chip`
    const seen = new Set()
    // r3 (R2-28): a span / div that LOOKS like a control (a bordered or filled rounded box with text, one of a
    // row of siblings that share its class, no role, no button) is a target too: the 1180 filter chips were plain
    // spans and the role-based set skipped them. Status pills (`.pill`), key caps, skeletons and badges are exempt.
    const looks = (el) => {
      if (!/^(SPAN|DIV)$/.test(el.tagName) || el.getAttribute('role') || el.closest(I0))
        return false
      if (el.matches('.pill,.kbdkey,.sk,.num,.t-cap,.t-foot,.iconbtn,.btn,.dsearch,.lead,.avatar'))
        return false
      const cs = getComputedStyle(el)
      const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())
      if (!own || parseFloat(cs.borderTopLeftRadius) < 8) return false
      const boxed = parseFloat(cs.borderTopWidth) > 0 && cs.borderTopStyle !== 'none'
      const filled = !/rgba?\(0, 0, 0, 0\)|transparent/.test(cs.backgroundColor)
      if (!boxed && !filled) return false
      const r = el.getBoundingClientRect()
      if (r.height > 60 || r.width > 320) return false
      const sib = [...(el.parentElement?.children ?? [])].filter(
        (s) => s !== el && s.tagName === el.tagName && s.className === el.className,
      )
      return sib.length > 0
    }
    const extra = [...document.querySelectorAll('span,div')].filter(looks)
    for (const el of [...document.querySelectorAll(I), ...extra]) {
      if (el.closest(OS) || !vis(el) || el.getAttribute('data-hit') === '44') continue
      // A control nested in another counted control is part of its hit area (a segment's inner pill); a
      // control inside a ROW is its own target and is measured.
      const par = el.parentElement?.closest(I0)
      if (par && seen.has(par)) continue
      seen.add(el)
      examined++
      const r = el.getBoundingClientRect()
      if (Math.round(r.width) < 44 || Math.round(r.height) < 44)
        out.target.push(`${name(el)} ${Math.round(r.width)}×${Math.round(r.height)}`)
    }
    for (const el of document.querySelectorAll('input,textarea,.input')) {
      if (el.closest(OS) || !vis(el)) continue
      const fs = parseFloat(getComputedStyle(el).fontSize)
      const kid = el.querySelector('span')
      const f = kid ? Math.min(fs, parseFloat(getComputedStyle(kid).fontSize)) : fs
      if (f < 16) out.input.push(`${name(el)} ${f}px`)
    }
  }
  // r7 (R6-04): text overlap in the header band of each scrollport.
  for (const ct of document.querySelectorAll('.content')) {
    const cb = ct.getBoundingClientRect()
    const top = cb.top
    const bot = Math.min(cb.bottom, cb.top + 160)
    const runs = []
    // A run hidden by an ancestor's clip (a line clamp, a scroller) is not painted: clip by every ancestor box.
    const clipOf = (el) => {
      let c = { l: cb.left, r: cb.right, t: top, b: bot }
      for (let a = el; a && a !== ct; a = a.parentElement) {
        const o = getComputedStyle(a)
        if (/hidden|clip|auto|scroll/.test(o.overflowX + o.overflowY)) {
          const r = a.getBoundingClientRect()
          c = {
            l: Math.max(c.l, r.left),
            r: Math.min(c.r, r.right),
            t: Math.max(c.t, r.top),
            b: Math.min(c.b, r.bottom),
          }
        }
      }
      return c
    }
    const tw = document.createTreeWalker(ct, NodeFilter.SHOW_TEXT)
    for (let n = tw.nextNode(); n; n = tw.nextNode()) {
      const el = n.parentElement
      if (!n.textContent.trim() || !el || el.closest(OS) || !vis(el)) continue
      const rg = document.createRange()
      rg.selectNodeContents(n)
      const c = clipOf(el)
      for (const r of rg.getClientRects()) {
        const y0 = Math.max(r.top, c.t)
        const y1 = Math.min(r.bottom, c.b)
        const x0 = Math.max(r.left, c.l)
        const x1 = Math.min(r.right, c.r)
        if (y1 - y0 > 2 && x1 - x0 > 2) runs.push({ el, x0, x1, y0, y1 })
      }
    }
    const hits = new Set()
    for (let i = 0; i < runs.length; i++)
      for (let j = i + 1; j < runs.length; j++) {
        const a = runs[i]
        const b = runs[j]
        if (a.el === b.el || a.el.contains(b.el) || b.el.contains(a.el)) continue
        const w = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0)
        const hgt = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0)
        if (w > 4 && hgt > 4) hits.add(`${name(a.el)} overlaps ${name(b.el)}`)
      }
    out.band.push(...hits)
  }
  // r7 (R6-29): extended hit boxes of `data-hit="44"` controls.
  {
    const CTL =
      'button,a,input,select,textarea,[role=button],[role=option],[role=tab],[role=menuitem],[role=switch],[role=radio],[role=checkbox],[role=link],.tgt'
    const boxOf = (el) => {
      const r = el.getBoundingClientRect()
      const w = Math.max(r.width, 44)
      const h = Math.max(r.height, 44)
      const cx = r.left + r.width / 2
      const cy = r.top + r.height / 2
      return { l: cx - w / 2, r: cx + w / 2, t: cy - h / 2, b: cy + h / 2 }
    }
    const ext = [...document.querySelectorAll('[data-hit="44"]')].filter(
      (el) => !el.closest(OS) && vis(el),
    )
    const all = [...document.querySelectorAll(CTL)].filter((el) => !el.closest(OS) && vis(el))
    for (const el of ext) {
      const e = boxOf(el)
      if (e.l < -0.5 || e.t < -0.5 || e.r > innerWidth + 0.5 || e.b > innerHeight + 0.5)
        out.hit.push(`${name(el)} hit box leaves the viewport`)
      for (const o of all) {
        if (o === el || o.contains(el) || el.contains(o)) continue
        // r8 (R7-11): both boxes are hit boxes. A neighbour that declares `data-hit="44"` is compared by its own
        // extended box, so two extensions that overlap between separated visuals are caught; each pair reports once.
        const ox = o.getAttribute('data-hit') === '44'
        if (ox && ext.indexOf(o) < ext.indexOf(el)) continue
        const b = ox
          ? boxOf(o)
          : (({ left: l, right: r, top: t, bottom: bb }) => ({ l, r, t, b: bb }))(
              o.getBoundingClientRect(),
            )
        const w = Math.min(e.r, b.r) - Math.max(e.l, b.l)
        const hh = Math.min(e.b, b.b) - Math.max(e.t, b.t)
        if (w > 1 && hh > 1)
          out.hit.push(`${name(el)} hit box overlaps ${name(o)}${ox ? ' hit box' : ''}`)
      }
    }
  }
  const dock = document.querySelector('.dock')
  if (dock) {
    const top = dock.getBoundingClientRect().top
    for (const result of document.querySelectorAll('[data-float]')) {
      if (vis(result) && result.getBoundingClientRect().bottom > top + 1) {
        out.float.push(`${name(result)} overlaps the create dock`)
      }
    }
  }
  // r7 (R6-20): at >= 640 nothing interactive sits under the floating corner stack (`[data-float]`) as drawn.
  if (innerWidth >= 640) {
    const fl = [...document.querySelectorAll('[data-float]')].filter((e) => vis(e))
    const CT = 'button,a,[role=button],[role=menuitem],[role=link],.lrow,tbody tr,.iconbtn,.btn'
    for (const f of fl) {
      const fr = f.getBoundingClientRect()
      for (const c of document.querySelectorAll(CT)) {
        if (f.contains(c) || c.contains(f) || c.closest('[data-float]') || c.closest(OS) || !vis(c))
          continue
        // the painted part only: clip by every ancestor that clips (a scroller, a card with overflow hidden)
        const b0 = c.getBoundingClientRect()
        const r = { left: b0.left, right: b0.right, top: b0.top, bottom: b0.bottom }
        for (let a = c.parentElement; a; a = a.parentElement) {
          const o = getComputedStyle(a)
          if (!/hidden|clip|auto|scroll/.test(o.overflowX + o.overflowY)) continue
          const q = a.getBoundingClientRect()
          r.left = Math.max(r.left, q.left)
          r.right = Math.min(r.right, q.right)
          r.top = Math.max(r.top, q.top)
          r.bottom = Math.min(r.bottom, q.bottom)
        }
        const w = Math.min(fr.right, r.right) - Math.max(fr.left, r.left)
        const hh = Math.min(fr.bottom, r.bottom) - Math.max(fr.top, r.top)
        if (w > 2 && hh > 2 && !c.closest('[role=dialog],[role=alertdialog]'))
          out.float.push(`${name(c)} under ${name(f)}`)
      }
    }
  }
  // r8 (R7-02): no chart text (an svg label, a legend entry) is cut by the top edge of the tab bar or painted under
  // the FAB in the frame as drawn. Text wholly below the tab bar's top edge is below the fold, not cut.
  {
    const tab = document.querySelector('nav.tabbar')?.getBoundingClientRect()
    const fab = [...document.querySelectorAll('.fab')]
      .filter((e) => vis(e))
      .map((e) => e.getBoundingClientRect())
    for (const t of document.querySelectorAll('svg[role=img] text, [data-legend] > span')) {
      if (t.closest(OS) || !vis(t) || !t.textContent.trim()) continue
      const r = t.getBoundingClientRect()
      if (tab && r.top < tab.top - 0.5 && r.bottom > tab.top + 1)
        out.chart.push(`«${t.textContent.trim()}» cut by the tab bar`)
      for (const f of fab) {
        const w = Math.min(f.right, r.right) - Math.max(f.left, r.left)
        const hh = Math.min(f.bottom, r.bottom) - Math.max(f.top, r.top)
        if (w > 1 && hh > 1) out.chart.push(`«${t.textContent.trim()}» under the FAB`)
      }
    }
  }
  // r7 (R6-14): a full-height side panel anchored to the right edge has the width of its class (§2 Side panel).
  for (const el of document.querySelectorAll('aside[role=dialog],[role=dialog][data-panel]')) {
    if (el.closest(OS) || !vis(el)) continue
    const r = el.getBoundingClientRect()
    if (Math.abs(r.right - innerWidth) > 1 || r.height < innerHeight * 0.8) continue
    const want = innerWidth < 1024 ? 400 : innerWidth < 1440 ? 420 : 480
    if (Math.round(r.width) !== want)
      out.panel.push(`${name(el)} ${Math.round(r.width)} px, want ${want}`)
  }
  out.examined = examined
  return out
}

const frames = mod.frames().filter((f) => !filter || f.name.includes(filter))
if (!frames.length) {
  console.error(`no frames match ${set}${filter ? ` / ${filter}` : ''}`)
  process.exit(1)
}
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH })
const totals = {
  overflow: 0,
  clip: 0,
  clipy: 0,
  pct: 0,
  never: 0,
  fab: 0,
  target: 0,
  input: 0,
  reach: 0,
  scrim: 0,
  home: 0,
  band: 0,
  hit: 0,
  chart: 0,
  panel: 0,
  float: 0,
  sib: 0,
}
let examinedAll = 0
for (const f of frames) {
  const page = await browser.newPage({ viewport: { width: f.w, height: f.h } })
  await page.setContent(f.html, { waitUntil: 'load' })
  await page.evaluate(() => document.fonts.ready)
  const coarse = !DIAGRAM.has(f.name) && (COARSE.has(f.name) || (await page.$('.touch')) !== null)
  const r = await page.evaluate(probe, coarse)
  examinedAll += r.examined
  delete r.examined
  const lines = Object.entries(r).flatMap(([k, v]) => v.map((x) => `  ${k.padEnd(8)} ${x}`))
  for (const [k, v] of Object.entries(r)) {
    if (!(k in totals)) throw new Error(`measure: unknown check "${k}" (add it to totals)`)
    totals[k] += v.length
  }
  if (lines.length) console.log(`${f.name}${coarse ? ' (coarse)' : ''}\n${lines.join('\n')}`)
  await page.close()
}
await browser.close()
console.log(
  `measured ${frames.length} frames · ${examinedAll} coarse targets examined · ${Object.entries(
    totals,
  )
    .map(([k, v]) => `${k} ${v}`)
    .join(' · ')}`,
)
process.exitCode = Object.values(totals).some(Boolean) ? 1 : 0
