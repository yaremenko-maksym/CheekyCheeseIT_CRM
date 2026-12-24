import { expect, type Page, type Route } from '@playwright/test'
import {
  CONTRACT_TEXT_HASH_HEADER,
  contractPreviewQuerySchema,
} from '../../../../packages/shared/src/schemas/contracts'

/**
 * Answers `GET /onboarding/contract/pdf`: without the hash of its text nothing can be signed. As the
 * API does, it answers 400 to a request that does not name the account.
 */
export const contractPdf = (route: Route, textHash = 'hash-1') => {
  const query = Object.fromEntries(new URL(route.request().url()).searchParams)
  if (!contractPreviewQuerySchema.safeParse(query).success) return route.fulfill({ status: 400 })
  return route.fulfill({
    status: 200,
    contentType: 'application/pdf',
    headers: {
      [CONTRACT_TEXT_HASH_HEADER]: textHash,
      'access-control-expose-headers': CONTRACT_TEXT_HASH_HEADER,
    },
    body: Buffer.from('%PDF-1.4 mock'),
  })
}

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
