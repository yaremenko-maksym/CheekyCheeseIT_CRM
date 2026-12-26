import { expect, test, type Locator, type Page } from '@playwright/test'

/** `PRESS_GUARD.ms` of the web app and a margin. */
const READ_MS = 600

/**
 * Presses an answer as a person who has read the question does. For its first half second a question,
 * a decision that has just moved up and a toast take no press, and nothing on the button shows it.
 */
export async function pressOnceRead(answer: Locator): Promise<void> {
  await expect(answer).toBeVisible()
  await answer.evaluate((_, ms) => new Promise((done) => setTimeout(done, ms)), READ_MS)
  await answer.click()
}

/**
 * The middle of a button once the panel it stands in has come to rest. A trial press is not enough:
 * a slow machine shows two equal frames of a panel that is still on its way in.
 */
export async function pointAtRest(button: Locator): Promise<{ x: number; y: number }> {
  return button.evaluate(async (el) => {
    const moving = () =>
      document
        .getAnimations()
        .filter(({ effect }) => (effect as KeyframeEffect | null)?.target?.contains(el))
    const place = () => {
      const { x, y, width, height } = el.getBoundingClientRect()
      return { x: x + width / 2, y: y + height / 2 }
    }
    let last = place()
    for (let still = 0; still < 5;) {
      await Promise.allSettled(moving().map((animation) => animation.finished))
      await new Promise(requestAnimationFrame)
      const now = place()
      still = now.x === last.x && now.y === last.y && moving().length === 0 ? still + 1 : 0
      last = now
    }
    return last
  })
}

/** The moments after an answer appeared at which a second press may still come. */
const EARLY = [0, 100, 250, 400]
/** A timer of a busy page may fire late: a press after this one would be a normal press. */
const TOO_LATE_MS = 430

/**
 * Waits inside the page for `testId` to appear, after `gone` has left when it is given, and presses
 * it at every moment of `EARLY`. Start it before the step that brings the answer, and await it after:
 * a press sent from here would come too late to be early. The clock of the page stamps the events.
 * A name that begins with «[» is a CSS selector, for an answer without a test id.
 */
export async function pressEarly(page: Page, testId: string, gone?: string): Promise<void> {
  const pressed = await page.evaluate(
    ({ testId, gone, moments, tooLate }) =>
      new Promise<number>((done) => {
        const find = (id: string) =>
          document.querySelector<HTMLElement>(id.startsWith('[') ? id : `[data-testid="${id}"]`)
        const look = () => {
          const answer = find(testId)
          if (!answer || (gone !== undefined && find(gone))) {
            requestAnimationFrame(look)
            return
          }
          const start = performance.now()
          let pressed = 0
          let left = moments.length
          for (const moment of moments)
            setTimeout(() => {
              if (performance.now() - start < tooLate) {
                answer.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
                answer.click()
                pressed += 1
              }
              left -= 1
              if (left === 0) done(pressed)
            }, moment)
        }
        look()
      }),
    { testId, gone, moments: EARLY, tooLate: TOO_LATE_MS },
  )
  expect(pressed, 'presses that were early').toBeGreaterThanOrEqual(2)
}

/**
 * Sends a write with a tap and presses the button once more: `at once`, some 10 ms later, or `with
 * the answer`, at the very moment the button stops waiting and before anything else can be drawn.
 */
export async function pressTwice(
  button: Locator,
  second: 'at once' | 'with the answer',
): Promise<void> {
  const page = button.page()
  await expect(button).toBeVisible()
  await page.waitForTimeout(READ_MS)
  const { x, y } = await pointAtRest(button)
  if (second === 'with the answer')
    await button.evaluate((el: HTMLElement) =>
      new MutationObserver((_, watch) => {
        if (el.getAttribute('aria-busy')) return
        watch.disconnect()
        el.click()
      }).observe(el, { attributes: true, attributeFilter: ['aria-busy'] }),
    )
  await page.touchscreen.tap(x, y)
  if (second === 'at once') {
    await page.waitForTimeout(10)
    await page.touchscreen.tap(x, y)
  }
  await page.waitForTimeout(600)
}

/**
 * Taps a button that closes its question or sheet, and the same place again `gap` ms after the
 * close, which may wait for an answer. `heard`: how many clicks of the second tap reached the page,
 * whatever stood there; `after`: when that tap really began; `due`: how many the page has to hear, by
 * that real time and not by `gap`, which a slow machine may miss. The page needs `hasTouch`.
 */
export async function tapAgainAfterClose(
  button: Locator,
  gap: number,
  /** Another place than the middle of the button; it may lie beside the sheet. */
  at?: { x: number; y: number },
): Promise<{ heard: number; after: number; due: number }> {
  const page = button.page()
  await expect(button).toBeVisible()
  await page.waitForTimeout(READ_MS)
  const middle = await pointAtRest(button)
  const { x, y } = at ?? middle
  await button.evaluate((el) => {
    const box = el.closest('[role=dialog], [role=alertdialog]')!
    const told = { closed: 0, pressed: 0, heard: 0 }
    Object.assign(window, { told })
    new MutationObserver(() => {
      if (told.closed || (box.isConnected && box.getAttribute('data-state') !== 'closed')) return
      told.closed = performance.now()
    }).observe(document, { subtree: true, childList: true, attributes: true })
    window.addEventListener(
      'pointerdown',
      (event) => {
        if (told.closed) told.pressed ||= event.timeStamp
      },
      true,
    )
    document.body.addEventListener('click', () => (told.heard += Number(told.pressed > 0)), true)
  })
  type Told = { told: { closed: number; pressed: number; heard: number } }
  await page.touchscreen.tap(x, y)
  await page.waitForFunction((ms) => {
    const { closed } = (window as unknown as Told).told
    return closed > 0 && performance.now() >= closed + ms
  }, gap)
  await page.touchscreen.tap(x, y)
  await page.waitForTimeout(300)
  const { closed, pressed, heard } = await page.evaluate(() => (window as unknown as Told).told)
  const after = pressed - closed
  // Pressed too late for the half second: the tap counts, and the short gap was not judged.
  if (gap < 500 && after >= 500)
    test.info().annotations.push({ type: 'not judged', description: `${gap} ms became ${after}` })
  return { heard, after, due: Number(after >= 500) }
}

/** A finger that stays on the glass while the page changes under it, and goes up 80 ms later. */
export async function holdWhile(
  page: Page,
  at: { x: number; y: number },
  change: () => Promise<unknown>,
): Promise<void> {
  const finger = await page.context().newCDPSession(page)
  const touch = (type: 'touchStart' | 'touchEnd', touchPoints: { x: number; y: number }[]) =>
    finger.send('Input.dispatchTouchEvent', { type, touchPoints })
  await touch('touchStart', [at])
  await change()
  await page.waitForTimeout(80)
  await touch('touchEnd', [])
  // A request of that press would have left by now.
  await page.waitForTimeout(300)
  await finger.detach()
}
