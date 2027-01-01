import type { Page } from '@playwright/test'

/**
 * Letters about 15 % wider than the font of the app, as on a system that does not have it. Both fonts
 * have the same widths: one comes with macOS and Windows, the other with most Linux systems. Call it
 * before `goto`.
 */
export async function useWideLetters(page: Page): Promise<void> {
  await page.addInitScript(() => {
    document.addEventListener('DOMContentLoaded', () => {
      const style = document.createElement('style')
      style.textContent = "* { font-family: Verdana, 'DejaVu Sans', sans-serif !important }"
      document.head.append(style)
    })
  })
}
