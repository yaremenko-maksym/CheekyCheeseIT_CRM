import { expect, type Locator, type Page } from '@playwright/test'

/**
 * A message with «Скасувати» can appear right under the finger that saved: the second tap of a double
 * tap must not take the action back. Call it before the action: the quiet time of the app is made
 * long, so that a slow machine cannot tap after it. `touch` taps the button by its place, as a finger.
 */
export async function longQuiet(page: Page): Promise<(undo: Locator) => Promise<void>> {
  await page.addStyleTag({
    content:
      '[data-feedback] button, [data-sonner-toast] :is(button, a) { animation-duration: 3s !important }',
  })
  return async (undo) => {
    await expect(undo).toBeVisible()
    const box = (await undo.boundingBox())!
    await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2)
  }
}

export const loud = (undo: Locator) =>
  expect.poll(() => undo.evaluate((el) => getComputedStyle(el).pointerEvents)).toBe('auto')
