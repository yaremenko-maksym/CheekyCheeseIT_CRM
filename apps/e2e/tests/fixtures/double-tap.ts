import type { Locator, Page } from '@playwright/test'
import { test } from '../fixtures'

/** The widths where a question stands at the bottom, under the finger, and the usual double taps. */
export function doubleTaps(cases: (gap: number) => void): void {
  for (const width of [320, 375]) {
    test.describe(`by touch at ${width}`, () => {
      test.use({ viewport: { width, height: 720 }, hasTouch: true, isMobile: true })
      for (const gap of [0, 100, 250, 400]) cases(gap)
    })
  }
}

/**
 * Two taps on one point, `gap` ms apart by the clock of the page: a slow machine does not stretch the
 * pause into two separate decisions. The clock runs on afterwards.
 */
export async function tapTwice(page: Page, target: Locator, gap: number): Promise<void> {
  const box = (await target.boundingBox())!
  const at = [box.x + box.width / 2, box.y + box.height / 2] as const
  await page.clock.install()
  await page.clock.pauseAt(Date.now() + 1000)
  await page.touchscreen.tap(...at)
  await page.clock.runFor(gap)
  await page.touchscreen.tap(...at)
  await page.clock.resume()
}
