import { expect, type Page } from '@playwright/test'

/**
 * Desktop `/finance` keeps every row action inside the row's «…» menu
 * (`tx-row-menu-<id>`). Open it before acting on, or asserting the absence of,
 * a `tx-row-<action>-<id>` item: with the menu closed an absence check passes
 * for the wrong reason. No-op when the menu is already open.
 */
export async function openRowMenu(page: Page, txId: string): Promise<void> {
  const trigger = page.getByTestId(`tx-row-menu-${txId}`)
  if ((await trigger.getAttribute('aria-expanded')) !== 'true') await trigger.click()
  // «Відкрити» is in every row's menu, so it proves the menu is open.
  await expect(page.getByTestId(`tx-row-open-${txId}`)).toBeVisible()
}
