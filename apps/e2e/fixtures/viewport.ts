import { expect, type Locator, type Page } from '@playwright/test'

/**
 * Changes the width and waits for the frame of the shell that belongs to it. The size arrives
 * before React has drawn the layout of that size, so a measure taken at once may still see the old
 * frame: a 768 px page beside the wide sidebar of the desktop.
 */
export async function resizeTo(page: Page, width: number, height: number): Promise<void> {
  await page.setViewportSize({ width, height })
  const frame = width < 640 ? 'mobile-tab-bar' : width < 1024 ? 'tablet-rail' : 'desktop-sidebar'
  await expect(page.getByTestId(frame)).toBeVisible()
}

/** An overlay scrollbar (macOS, phones) and the classic one of Linux and Windows. */
export const SCROLLBARS = [0, 15] as const

/**
 * Sets the room a scrollbar takes, so that a measure does not depend on the system it runs on.
 * After `goto`. The shell always reserves that room, which shows that the setting works.
 */
export async function setScrollbar(page: Page, size: (typeof SCROLLBARS)[number]): Promise<void> {
  await page.addStyleTag({
    content: size
      ? `*::-webkit-scrollbar { width: ${size}px; height: ${size}px; }`
      : '* { scrollbar-width: none !important; }',
  })
  const taken = () =>
    page
      .getByTestId('app-content')
      .evaluate((main: HTMLElement) => main.offsetWidth - main.clientWidth)
  await expect.poll(taken).toBe(size)
}

/** The heights of `rows` on every one of `sizes`, in the order given. */
export async function heightsOnEveryWidth(
  page: Page,
  rows: Locator,
  sizes: ReadonlyArray<readonly [number, number]>,
): Promise<number[][]> {
  const all: number[][] = []
  for (const [width, height] of sizes) {
    await resizeTo(page, width, height)
    all.push(
      await rows.evaluateAll((found) =>
        found.map((row) => Math.round(row.getBoundingClientRect().height)),
      ),
    )
  }
  return all
}

/** Neither the page nor the section of the admin, which scrolls by itself, is wider than its room. */
export async function expectNoAdminOverflow(page: Page): Promise<void> {
  const overflow = await page
    .getByTestId('admin-content')
    .evaluate((content) =>
      [document.documentElement, content].map((one) =>
        Math.max(0, one.scrollWidth - one.clientWidth),
      ),
    )
  expect(overflow).toEqual([0, 0])
}
