import assert from 'node:assert/strict'

// Geometry per frame: no horizontal overflow; every value of a key track starts on one x (off-grid rows);
// every row of a table/list sits on its header's tracks; targets >= 44 px on touch classes (< 1024) and
// >= 24 px on desktop (WCAG 2.5.8); the phone top-bar title is centred on the bar; no control wraps.
export async function measure(page, frame) {
  const data = await page.evaluate(() => {
    const box = (el) => {
      const { x, y, width, height } = el.getBoundingClientRect()
      return [x, y, width, height].map(Math.round)
    }
    const vis = (el) => el.checkVisibility({ checkVisibilityCSS: true })
    const tracks = [...document.querySelectorAll('[data-keytrack]')].map((dl) =>
      [...dl.querySelectorAll(':scope > .kv > dd')].map((dd) => box(dd)[0]),
    )
    const tables = [
      ...new Set([...document.querySelectorAll('[data-trow]')].map((r) => r.parentElement)),
    ].map((p) =>
      [...p.querySelectorAll(':scope > [data-trow]')].map((r) =>
        [...r.children].map((c) => box(c)[0]),
      ),
    )
    const roots = [
      ...document.querySelectorAll('[data-screen],[data-ov],[data-panehead],.topbar,header'),
    ]
    const targets = [
      ...new Set(
        roots.flatMap((r) => [...r.querySelectorAll('button,a,[role=button],[role=switch]')]),
      ),
    ]
      .filter(vis)
      .map((el) => {
        const [, , w, h] = box(el)
        const hit = Number(el.dataset.hit || 0)
        return [
          Math.max(w, hit),
          Math.max(h, hit),
          el.getAttribute('aria-label') || el.textContent.trim(),
        ]
      })
    const wrapped = [...document.querySelectorAll('[data-screen] button,[data-ov] button')]
      .filter(vis)
      .filter((el) => {
        const tw = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
        const lines = new Set()
        while (tw.nextNode()) {
          if (!tw.currentNode.textContent.trim()) continue
          const r = new Range()
          r.selectNodeContents(tw.currentNode)
          for (const q of r.getClientRects()) if (q.height > 8) lines.add(Math.round(q.top))
        }
        return lines.size > 1 && !el.querySelector('[data-fixture]')
      }).length
    const title = document.querySelector('.topbar .title')
    const t = title && title.firstElementChild
    const id = document.querySelector('[data-identity]')
    const nav = document.querySelector('[data-sidenav]')
    const bar = document.querySelector('.topbar,[data-panehead]')
    const strip = document.querySelector('[data-atabs]')
    return {
      horizontal: document.documentElement.scrollWidth,
      tracks,
      tables,
      targets,
      wrapped,
      centre: t
        ? Math.round(t.getBoundingClientRect().x + t.getBoundingClientRect().width / 2)
        : null,
      device: Math.round(document.querySelector('.device').getBoundingClientRect().width),
      identity: id ? box(id) : null,
      sidenav: nav ? box(nav) : null,
      bar: bar ? box(bar).slice(1, 4) : null,
      strip: strip ? box(strip) : null,
    }
  })
  let offGrid = 0
  for (const xs of data.tracks) offGrid += xs.filter((x) => x !== xs[0]).length
  for (const rows of data.tables)
    for (const r of rows) if (r.some((x, i) => x !== rows[0][i])) offGrid++
  assert.equal(offGrid, 0, `off-grid rows: ${frame.name}`)
  assert.equal(data.horizontal, frame.width, `Overflow: ${frame.name}`)
  assert.equal(data.wrapped, 0, `Wrapped control: ${frame.name}`)
  const min = frame.width < 1024 ? 44 : 24
  const small = data.targets.filter(([w, h]) => w < min || h < min)
  assert.deepEqual(small, [], `Small target: ${frame.name}`)
  if (frame.width < 640 && data.centre !== null)
    assert(
      Math.abs(data.centre - data.device / 2) <= 1,
      `Title off centre: ${frame.name} ${data.centre}`,
    )
  return {
    name: frame.name,
    base: frame.base,
    width: frame.width,
    offGrid,
    targets: data.targets.length,
    identity: data.identity,
    sidenav: data.sidenav,
    bar: data.bar,
    strip: data.strip,
  }
}
