// OD-1 / OD-2 (owner decisions 2026-11-29): the UI-text lint.
// Usage: node uitext.mjs <shell|primitives|all> [frame-name-filter]   (same env as measure.mjs)
// Fails on, in any rendered UI text node or accessible name (aria-label, aria-description, aria-valuetext,
// title, alt, placeholder) of any frame:
//   dot    — the middle dot «·» (U+00B7) used anywhere (OD-1: no dot separators in product UI text);
//   dash   — «—» (U+2014) anywhere, or «–» (U+2013) anywhere except between two digits («9–17», a range);
//   empty  — a text node or a table / value cell that is only «—», «–» or «-» (an empty value is said in words).
// Allowed (OD-2): the minus U+2212 («−1 200,00 USD») and a hyphen inside a word («HR-скринінг»).
// Exempt, as in strings.mjs: drawn OS chrome (.status, .kbd, .kbar, .homebar) and [data-note] annotations,
// which are documentation drawn beside the UI, not UI text.
// The detector is self-tested before any frame is read: a planted offender must be caught and an allowed form
// must pass, or the run exits 1 (a lint that cannot fail is falsely green).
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

/** One string -> the list of offences in it (pure, shared by the self-test and the page walk). */
export function offences(s) {
  const t = s.replace(/[  ]/g, ' ')
  const out = []
  if (t.includes('·')) out.push('dot')
  if (t.includes('—')) out.push('dash')
  if (/–/.test(t.replace(/(\d)–(?=\d)/g, '$1'))) out.push('dash')
  if (/^\s*[—–-]\s*$/.test(t)) out.push('empty')
  return [...new Set(out)]
}

// ---- self-test (negative and positive cases) --------------------------------------------------------------
const MUST_FAIL = [
  '14:20 · Витрата · Проєкт «Альфа»',
  'Профіль · Адміністратор',
  'Олег Ткач та команда «Альфа» — пов’язана пара',
  'Ставка – 20%',
  '—',
  '-',
]
const MUST_PASS = ['−1 200,00 USD', 'HR-скринінг', '9–17', 'Не вказано', 'Профіль']
const selfFail = [
  ...MUST_FAIL.filter((s) => !offences(s).length).map((s) => `not caught «${s}»`),
  ...MUST_PASS.filter((s) => offences(s).length).map((s) => `false hit «${s}»`),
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

function collect() {
  const OS = '.status,.kbd,.kbar,.homebar,[data-note],.board > h2,.board .cap,.label-note'
  const out = []
  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    const el = n.parentElement
    if (!el || el.closest(OS) || /^(STYLE|SCRIPT)$/i.test(el.tagName)) continue
    if (n.textContent.trim()) out.push(['text', n.textContent])
  }
  const ATTR = ['aria-label', 'aria-description', 'aria-valuetext', 'title', 'alt', 'placeholder']
  for (const el of document.querySelectorAll(ATTR.map((a) => `[${a}]`).join(','))) {
    if (el.closest(OS)) continue
    for (const a of ATTR) if (el.hasAttribute(a)) out.push([a, el.getAttribute(a)])
  }
  return out
}

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH })
const hits = [] // [frame, kind, where, text]
let nRead = 0
for (const f of frames) {
  const page = await browser.newPage({ viewport: { width: f.w, height: f.h } })
  await page.setContent(f.html, { waitUntil: 'load' })
  for (const [where, text] of await page.evaluate(collect)) {
    nRead++
    for (const k of offences(text)) hits.push([f.name, k, where, text.replace(/\s+/g, ' ').trim()])
  }
  await page.close()
}
await browser.close()
for (const [fr, k, w, t] of hits) console.log(`${k.padEnd(5)} ${fr}  ${w}  «${t.slice(0, 90)}»`)
const by = (k) => hits.filter((h) => h[1] === k).length
console.log(
  `uitext ${set}: ${frames.length} frames, ${nRead} text nodes and names read, self-test ${MUST_FAIL.length + MUST_PASS.length} cases ok\n` +
    `  dot ${by('dot')}, dash ${by('dash')}, empty ${by('empty')}, frames with a hit ${new Set(hits.map((h) => h[0])).size}`,
)
process.exitCode = hits.length || !nRead ? 1 : 0
