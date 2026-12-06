import assert from 'node:assert/strict'
import { strings } from './public-invoice.mjs'

export function checkTable(markdown) {
  // Prettier pads table cells, so compare trimmed cells, not the raw line.
  // SOL-D-1: only the «## Strings» section counts; a state table row must not mask a stale string.
  const section = markdown.split(/^## Strings$/m)[1]?.split(/^## /m)[0] ?? ''
  assert(section, 'No «## Strings» section')
  const rows = section.split('\n').map((l) =>
    l
      .split('|')
      .slice(1, -1)
      .map((c) => c.trim()),
  )
  for (const [key, [uk, en]] of Object.entries(strings)) {
    assert(
      rows.some((c) => c[0] === `\`${key}\`` && c[1] === uk && c[2] === en),
      `Missing Strings row: ${key}`,
    )
  }
  return Object.keys(strings).length
}

export async function checkStrings(page, { lang }) {
  const items = await page.locator('body').evaluate((body) => {
    const items = []
    const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT)
    while (walker.nextNode()) {
      const { parentElement, textContent } = walker.currentNode
      if (!textContent.trim() || !parentElement.checkVisibility({ checkVisibilityCSS: true }))
        continue
      if (parentElement.closest('svg,[data-fixture]')) continue
      items.push([parentElement.dataset.copy, textContent.trim()])
    }
    return items
  })
  const banned = await page.locator('body').innerText()
  const counts = Object.fromEntries(
    ['·', '—', '…'].map((glyph) => [glyph, banned.split(glyph).length - 1]),
  )
  assert(
    Object.values(counts).every((count) => count === 0),
    JSON.stringify(counts),
  )
  // SOL-D-21: the expected «{count}» is the number of signature rows the frame draws, not the heading's own number.
  const drawn = String(await page.locator('.signature').count())
  for (const [key, text] of items) {
    assert.equal(
      text,
      strings[key]?.[lang === 'uk' ? 0 : 1].replace('{count}', drawn),
      `Unmapped copy: ${text}`,
    )
    assert(!/[ыэъё]/i.test(text), `Unexpected copy: ${text}`)
  }
  return { count: items.length, ...counts }
}
