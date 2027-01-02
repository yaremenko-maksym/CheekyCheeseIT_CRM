import { expect, type Locator, type Page } from '@playwright/test'

/**
 * Desktop `/finance` keeps every row action inside the row's «…» menu
 * (`tx-row-menu-<id>`). Open it before acting on, or asserting the absence of,
 * a `tx-row-<action>-<id>` item: with the menu closed an absence check passes
 * for the wrong reason. No-op when the menu is already open.
 */
export async function openRowMenu(page: Page, txId: string): Promise<void> {
  const trigger = page.getByTestId(`tx-row-menu-${txId}`)
  // The table may still be loading on a busy stack: the same 15 s the specs give a first row.
  await expect(trigger).toBeAttached({ timeout: 15_000 })
  if ((await trigger.getAttribute('aria-expanded')) !== 'true') await trigger.click()
  // «Відкрити» is in every row's menu, so it proves the menu is open.
  await expect(page.getByTestId(`tx-row-open-${txId}`)).toBeVisible()
}

/**
 * Desktop `/finance` keeps the status of a PAID row and a rejection reason out of the row: open
 * the row's detail (overlay below 1440, docked from 1440) to read them. Returns the detail.
 */
export async function openRowDetail(page: Page, txId: string): Promise<Locator> {
  await page.getByTestId(`tx-row-${txId}`).click()
  const detail = page.getByTestId(/^finance-detail-(overlay|docked)$/)
  await expect(detail).toBeVisible()
  return detail
}

/** Closes the row detail with `Esc` (it returns focus to the row). */
export async function closeRowDetail(page: Page): Promise<void> {
  await page.keyboard.press('Escape')
  await expect(page.getByTestId(/^finance-detail-(overlay|docked)$/)).toHaveCount(0)
}
