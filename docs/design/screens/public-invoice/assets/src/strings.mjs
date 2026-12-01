import assert from 'node:assert/strict'
import { strings } from './public-invoice.mjs'

export function checkTable(markdown) {
  for (const [key, [uk, en]] of Object.entries(strings)) {
    assert(markdown.includes(`| \`${key}\` | ${uk} | ${en} |`), `Missing Strings row: ${key}`)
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
  for (const [key, text] of items) {
    assert.equal(
      text,
      strings[key]?.[lang === 'uk' ? 0 : 1].replace('{count}', '2'),
      `Unmapped copy: ${text}`,
    )
    assert(!/[ыэъё]/i.test(text), `Unexpected copy: ${text}`)
  }
  return { count: items.length, ...counts }
}
