import { expect, type Locator, type Page } from '@playwright/test'

/** After the question is there, ms: all of them inside its quiet start of 500 ms. */
const GAPS = [0, 100, 200, 300, 450]

/** A phone of 320, a phone of 375, a tablet and a desktop. */
export const HANDS = [
  { viewport: { width: 320, height: 568 }, hasTouch: true },
  { viewport: { width: 375, height: 812 }, hasTouch: true },
  { viewport: { width: 768, height: 1024 }, hasTouch: true },
  { viewport: { width: 1440, height: 900 }, hasTouch: false },
]

/** Waits until a question that has just opened takes a press. */
export async function takesPress(button: Locator): Promise<Locator> {
  await button.waitFor()
  await button.page().waitForTimeout(550)
  return button
}

type Point = { x: number; y: number }
type Times = { opened: number; pressed: number }

/** Notes in the page when the last dialog appeared and when the last press began. */
async function watchTimes(page: Page) {
  await page.addInitScript(() => {
    const times = { opened: 0, pressed: 0 }
    Object.assign(window, { times })
    let count = 0
    new MutationObserver(() => {
      const now = document.querySelectorAll('[role=dialog], [role=alertdialog]').length
      if (now > count) times.opened = performance.now()
      count = now
    }).observe(document, { childList: true, subtree: true })
    addEventListener('pointerdown', (e) => (times.pressed = e.timeStamp), true)
  })
}
const readTimes = (page: Page) => page.evaluate(() => (window as unknown as { times: Times }).times)

export async function centre(target: Locator): Promise<Point> {
  const box = (await target.boundingBox())!
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
}

/** The middle of what two boxes share, if they share enough for a finger. */
export async function shared(
  a: Locator,
  b: { x: number; y: number; width: number; height: number },
) {
  const box = (await a.boundingBox())!
  const left = Math.max(box.x, b.x)
  const right = Math.min(box.x + box.width, b.x + b.width)
  const top = Math.max(box.y, b.y)
  const bottom = Math.min(box.y + box.height, b.y + b.height)
  return right - left > 8 && bottom - top > 8
    ? { x: (left + right) / 2, y: (top + bottom) / 2 }
    : undefined
}

export const press = (page: Page, touch: boolean, { x, y }: Point) =>
  touch ? page.touchscreen.tap(x, y) : page.mouse.click(x, y)

/**
 * Opens the question by a press and presses again after every one of the gaps, on the answer and
 * beside the question: it stays open with the focus inside, and nothing is sent. `open` starts from a fresh page and
 * says where to press; on `answer` the second press goes, so no layout can hide a fault.
 */
export async function expectQuietStart(
  page: Page,
  touch: boolean,
  {
    open,
    question,
    answer,
    writes,
  }: {
    open: () => Promise<Point>
    question: Locator
    answer: Locator
    /** Filled by the mocks of the page. */
    writes: string[]
  },
): Promise<void> {
  await watchTimes(page)
  // A page with a typed text asks before the next opening leaves it.
  page.on('dialog', (d) => void d.accept())
  for (const gap of GAPS)
    for (const where of ['answer', 'beside'] as const) {
      const what = `${where} after ${gap} ms`
      // A slow machine may press too late; that says nothing about the quiet start, so again.
      await expect(async () => {
        const first = await open()
        writes.length = 0
        await press(page, touch, first)
        await question.waitFor()
        const at = where === 'answer' ? await centre(answer) : { x: 4, y: 4 }
        await page.evaluate(
          (ms) =>
            new Promise((done) => {
              const { opened } = (window as unknown as { times: Times }).times
              setTimeout(done, opened + ms - performance.now())
            }),
          gap,
        )
        await press(page, touch, at)
        const { opened, pressed } = await readTimes(page)
        expect(pressed - opened, 'pressed in time').toBeLessThan(500)
        await page.waitForTimeout(300)
        expect.soft(writes, `${what}: requests`).toEqual([])
        expect.soft(await question.count(), `${what}: the question`).toBe(1)
        // On a control of the box or on the box itself: a sheet of a phone takes the focus whole.
        const hasFocus = await question.evaluate((box) => box.contains(document.activeElement))
        expect.soft(hasFocus, `${what}: the focus`).toBe(true)
      }).toPass({ timeout: 20_000 })
    }
}
