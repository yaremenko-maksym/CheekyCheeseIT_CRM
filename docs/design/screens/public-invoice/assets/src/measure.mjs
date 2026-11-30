import assert from 'node:assert/strict'

export async function measure(page, frame) {
  const data = await page.evaluate(() => {
    const box = (el) => {
      const { x, y, width, height } = el.getBoundingClientRect()
      return [x, y, width, height].map(Math.round)
    }
    const boxes = (selector) => [...document.querySelectorAll(selector)].map(box)
    const buttons = [...document.querySelectorAll('button')].filter((el) =>
      el.checkVisibility({ checkVisibilityCSS: true }),
    )
    const controlWrap = buttons.filter((el) => {
      const range = new Range()
      range.selectNodeContents(el.querySelector('[data-copy]'))
      return range.getClientRects().length !== 1 || el.scrollWidth > el.clientWidth
    }).length
    const title = document.querySelector('h1')
    return {
      horizontal: document.documentElement.scrollWidth,
      top: boxes('.public-top')[0],
      actionSlots: boxes('.actions button'),
      body: boxes('main > article, main > section')[0],
      documentRows: boxes('.summary, .detail-row, .signature, .verified'),
      titles: boxes('.section h2'),
      signatures: [...document.querySelectorAll('.signature')].map((row) =>
        ['.sig-cell', '.sig-value'].flatMap((selector) =>
          [...row.querySelectorAll(selector)].map((el) => box(el)[0]),
        ),
      ),
      headings: boxes('.signature-head > span').map((cell) => cell[0]),
      detail: boxes('.detail-row dd').map((cell) => cell[0]),
      buttons: buttons.map(box),
      controlWrap,
      centered: Math.round(title.getBoundingClientRect().x + title.offsetWidth / 2),
    }
  })
  let offGrid = 0
  for (const columns of data.signatures) {
    if (columns.some((x, i) => x !== data.signatures[0][i])) offGrid++
    if (frame.width >= 640 && columns.slice(0, 4).some((x, i) => x !== data.headings[i])) offGrid++
  }
  offGrid += data.detail.filter((x) => x !== data.detail[0]).length
  assert.equal(offGrid, 0, frame.name)
  assert.equal(data.horizontal, frame.width, `Overflow: ${frame.name}`)
  assert.equal(data.controlWrap, 0, `Wrapped control: ${frame.name}`)
  assert(
    data.buttons.every(([, , w, h]) => w >= 44 && h >= 44),
    `Small target: ${frame.name}`,
  )
  if (frame.width < 640) assert.equal(data.centered, Math.round(frame.width / 2))
  return { ...data, offGrid }
}
