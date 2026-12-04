import assert from 'node:assert/strict'

// The masking matrix: a key the viewer cannot see today never renders; the page h1 exists once.
export async function assertFrame(page, frame) {
  const present = await page.evaluate(() => [
    ...new Set([...document.querySelectorAll('[data-copy]')].map((e) => e.dataset.copy)),
  ])
  for (const k of frame.forbid)
    assert(!present.includes(k), `${frame.name}: masked key rendered: ${k}`)
  const h1 = await page.locator('h1').count()
  assert.equal(h1, 1, `${frame.name}: one h1`)
  return frame.forbid.length
}

// Nothing jumps: at one width, the title bar and the admin section strip ([data-atabs]) keep one box in
// every frame that has them.
export function assertStable(geometry) {
  let n = 0
  const byWidth = new Map()
  for (const g of geometry.values()) {
    if (!byWidth.has(g.width)) byWidth.set(g.width, [])
    byWidth.get(g.width).push(g)
  }
  for (const [w, list] of byWidth) {
    for (const key of ['bar', 'strip']) {
      const has = list.filter((g) => g[key])
      for (const g of has) {
        assert.deepEqual(g[key], has[0][key], `${key} moved at ${w}: ${g.name} vs ${has[0].name}`)
        n++
      }
    }
  }
  return n
}
