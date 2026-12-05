import assert from 'node:assert/strict'
import { strings } from './system.mjs'

// Every key in the generator has its exact `uk` / `en` row in the spec's Strings table.
export function checkTable(markdown) {
  // Prettier pads table cells, so compare trimmed cells, not the raw line.
  const rows = new Map(
    markdown
      .split('\n')
      .map((l) =>
        l
          .split('|')
          .slice(1, -1)
          .map((c) => c.trim()),
      )
      .filter((c) => c.length === 3 && /^`\w+`$/.test(c[0]))
      .map(([k, uk, en]) => [k.slice(1, -1), [uk, en]]),
  )
  for (const [key, [uk, en]] of Object.entries(strings)) {
    assert.deepEqual(rows.get(key), [uk, en], `Missing or stale Strings row: ${key}`)
  }
  return Object.keys(strings).length
}

// Inside this screen's own markup ([data-screen], [data-ov]) every visible text node is either a mapped
// string (data-copy) or invented data (data-fixture); foundation-owned blocks ([data-foundation]) are skipped.
// The banned glyphs are counted over the WHOLE rendered page, chrome included.
export async function checkStrings(page) {
  const { items, unmapped } = await page.evaluate(() => {
    const items = []
    const unmapped = []
    for (const root of document.querySelectorAll('[data-screen],[data-ov]')) {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
      while (walker.nextNode()) {
        const { parentElement: el, textContent } = walker.currentNode
        if (!textContent.trim() || !el.checkVisibility({ checkVisibilityCSS: true })) continue
        if (el.closest('svg,[data-fixture],[data-foundation]')) continue
        const copy = el.closest('[data-copy]')
        if (!copy) unmapped.push(textContent.trim())
        else items.push([copy.dataset.copy, copy.textContent.trim()])
      }
    }
    return { items, unmapped }
  })
  assert.deepEqual(unmapped, [], 'Unmapped copy')
  const text = await page.locator('body').innerText()
  const counts = Object.fromEntries(['·', '—', '…'].map((g) => [g, text.split(g).length - 1]))
  assert(
    Object.values(counts).every((n) => n === 0),
    JSON.stringify(counts),
  )
  for (const [key, value] of items) {
    assert(strings[key], `Unknown key ${key}`)
    // The foundation page binds short words with a no-break space at runtime: compare it as a normal space.
    const nb = (t) => t.replace(/\u00a0/g, ' ')
    assert.equal(nb(value), nb(strings[key][0]), `Copy drift: ${key}`)
    assert(!/[ыэъё]/i.test(value), `Russian letter: ${value}`)
  }
  return { count: items.length, ...counts }
}
