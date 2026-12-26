/**
 * What a check that measures or photographs a page pins, so that it sees the same page on every
 * run and every system. `pinBeforeLoad` goes before the first `goto`, `pinAfterLoad` after the
 * page's content is there.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { Page } from '@playwright/test'

export const DESKTOP = 1440
export const PHONE = 375

/**
 * Two things that differ between macOS and the CI runner:
 *   - the font: the app takes Inter from Google Fonts, and without it, or before it arrives, text
 *     falls back to the font of the machine;
 *   - the scrollbar: 15px of the scrolled panel on Linux, an overlay on macOS (and on a phone).
 */
const SAME_ON_EVERY_OS = `* { scrollbar-width: none; } @font-face { font-family: Inter; font-weight: 100 900; src: url(data:font/ttf;base64,${readFileSync(
  resolve(__dirname, '../../api/src/assets/fonts/Roboto-Regular.ttf'),
  'base64',
)}); }`

export async function pinBeforeLoad(page: Page, width: number): Promise<void> {
  await page.setViewportSize({ width, height: width === PHONE ? 812 : 900 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  // nothing on the page may depend on the day of the run (overdue marks, month lists, "today")
  await page.clock.setFixedTime('2026-12-15T09:00:00.000Z')
  await page.route(/fonts\.googleapis\.com/, (r) => r.abort())
}

export async function pinAfterLoad(page: Page): Promise<void> {
  await page.addStyleTag({ content: SAME_ON_EVERY_OS })
  await page.evaluate(() => document.fonts.load('16px Inter'))
}
