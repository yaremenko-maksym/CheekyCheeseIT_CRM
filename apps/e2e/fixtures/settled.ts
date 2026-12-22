import type { Page } from '@playwright/test'

/**
 * Resolves when the page has drawn its last change: two frames for the re-render that a resize or
 * a click starts, then the end of every running transition. Endless ones (spinners) are skipped.
 *
 * Use it before a check that Playwright cannot retry (a measured box, a screenshot, "no request
 * was sent", "no warning was logged"). Before a retrying `expect` it is not needed.
 */
export async function settled(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const nextFrame = () => new Promise((resolve) => requestAnimationFrame(resolve))
    await nextFrame()
    await nextFrame()
    const running = document
      .getAnimations()
      .filter(
        (a) => a.playState === 'running' && a.effect?.getComputedTiming().endTime !== Infinity,
      )
    await Promise.allSettled(running.map((a) => a.finished))
  })
}
