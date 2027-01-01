import type { Page } from '@playwright/test'

/**
 * Letters wider than those of the app on any system: a wide font, and room between its letters, because
 * without that room a local run was narrower than the browser of CI. Measured on the filter of 120
 * waiting rows at 320 px as it was before: CI 3 px (uk) and 18 px (en) too wide, here 4 and 23.
 * Call it before `goto`.
 */
export async function useWideLetters(page: Page): Promise<void> {
  await page.addInitScript(() => {
    document.addEventListener('DOMContentLoaded', () => {
      const style = document.createElement('style')
      style.textContent =
        "* { font-family: Verdana, 'DejaVu Sans', sans-serif !important; letter-spacing: 0.05em !important }"
      document.head.append(style)
    })
  })
}
