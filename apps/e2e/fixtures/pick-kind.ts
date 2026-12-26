import type { Locator, Page } from '@playwright/test'

/** Opens the kind picker of the add-transaction sheet. Its rows are portalled out of the sheet. */
export async function openKindPicker(scope: Page | Locator): Promise<void> {
  await scope.getByTestId('create-transaction-kind-trigger').click()
}

/** Picks the kind of a new transaction, e.g. `expense`; `scope` is the page or the open sheet. */
export async function pickKind(scope: Page | Locator, kind: string): Promise<void> {
  const page = 'page' in scope ? scope.page() : scope
  await openKindPicker(scope)
  await page.getByTestId(`create-transaction-type-${kind}`).click()
}
