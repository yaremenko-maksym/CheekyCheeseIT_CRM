import type { Page } from '@playwright/test'

/**
 * Two frames for the re-render that a resize or a click starts, then the end of every finite CSS
 * transition, CSS animation or Web Animation that runs at that moment (`document.getAnimations()`).
 *
 * It does NOT see motion driven by script (Framer springs and layout, a scroll moved per frame),
 * an animation that starts later, or a request. Wait for those by their own result.
 *
 * Use it before a check that Playwright cannot retry: a measured box, a screenshot, a warning that
 * React logs while it renders. Before a retrying `expect` it is not needed. It is no window for
 * "nothing happens later": such a check needs a later event or a fixed wait.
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
