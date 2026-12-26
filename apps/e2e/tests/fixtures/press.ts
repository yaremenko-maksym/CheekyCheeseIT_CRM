import { expect, type Locator, type Page } from '@playwright/test'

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
