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

// Nothing jumps: at one width, the identity block and the section list sit at the same box in every
// overview variant, and the phone/tablet title bar has one geometry across every frame.
export function assertStable(geometry) {
  let n = 0
  const byWidth = new Map()
  for (const g of geometry.values()) {
    if (!byWidth.has(g.width)) byWidth.set(g.width, [])
    byWidth.get(g.width).push(g)
  }
  for (const [w, list] of byWidth) {
    const views = list.filter((g) => g.base.startsWith('view-') && g.identity)
    for (const g of views) {
      assert.deepEqual(
        g.identity.slice(0, 2),
        views[0].identity.slice(0, 2),
        `identity moved: ${g.name} vs ${views[0].name}`,
      )
      n++
      if (g.sidenav) {
        assert.deepEqual(
          g.sidenav.slice(0, 2),
          views.find((x) => x.sidenav).sidenav.slice(0, 2),
          `section list moved: ${g.name}`,
        )
        n++
      }
    }
    const bars = list.filter((g) => g.bar)
    for (const g of bars) {
      assert.deepEqual(g.bar, bars[0].bar, `title bar moved at ${w}: ${g.name}`)
      n++
    }
  }
  return n
}
