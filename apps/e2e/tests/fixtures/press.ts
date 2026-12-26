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

/** The moments after an answer appeared at which a second press may still come. */
export const EARLY = [0, 100, 250, 450]

/**
 * Waits inside the page for `testId` to appear, after `gone` has left when it is given, and presses
 * it at every moment of `EARLY`. Start it before the step that brings the answer, and await it after:
 * a press sent from here would come too late to be early. The clock of the page stamps the events.
 */
export function pressEarly(page: Page, testId: string, gone?: string): Promise<number> {
  return page.evaluate(
    ({ testId, gone, moments }) =>
      new Promise<number>((done) => {
        const find = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`)
        const look = () => {
          const answer = find(testId)
          if (!answer || (gone !== undefined && find(gone))) {
            requestAnimationFrame(look)
            return
          }
          let pressed = 0
          for (const moment of moments)
            setTimeout(() => {
              answer.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
              answer.click()
              pressed += 1
              if (pressed === moments.length) done(pressed)
            }, moment)
        }
        look()
      }),
    { testId, gone, moments: EARLY },
  )
}
