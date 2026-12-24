import { expect, type Page } from '@playwright/test'

/**
 * The consent on the contract step opens once the contract has been opened. The download stands for
 * that here: a headless browser has no PDF viewer.
 */
export async function readContract(page: Page): Promise<void> {
  await page.getByTestId('open-contract-button').click()
  const download = page.waitForEvent('download')
  await page.getByTestId('contract-download').click()
  await download
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('contract-preview-dialog')).toHaveCount(0)
}
