/**
 * manager-cash-writes.spec.ts — manager-role plan PR 7b part 1, web side (task item 5).
 *
 * A MANAGER reaches the forms the API now allows him, and nothing else:
 *   - the create dialog offers ADMIN_INCOME, SALARY and EXPENSE (owner 2026-12-12, #1629) only;
 *   - "Розрахуватися" on a SALARY reminder and on a company IOU of his snapshot opens the dialog
 *     with himself as the only payer (ADMIN_PERSONAL) — no company account, no ADMIN directory.
 *
 * Mock-based: who may write which row is proved over real HTTP by the
 * `apps/api/src/finance/manager-cash-*.rbac.integration.spec.ts` specs. His rows arrive masked
 * (`mapTxForManager`: party ids, names and `dropCascadeOrigin` are null), as below.
 */

import { test, expect, type Page } from '@playwright/test'
import { USERS, PROJECTS, mockAuthAs, API_GLOB, API_RE } from './fixtures'
import { loadMessages, assertInCatalog } from '../fixtures/catalog'
import type { MockUser } from './fixtures/mock-data'
import { openRowMenu } from './fixtures/row-menu'

const MANAGER = {
  ...USERS.junior,
  id: 'a0000000-0000-4000-8000-0000000000d1',
  email: 'manager@cheekycheese.dev',
  displayName: 'Manager User',
  role: 'MANAGER',
} as unknown as MockUser

const MASKED = {
  amount: '560.000000',
  currency: 'USDT',
  senderId: null,
  senderLabel: null,
  senderName: null,
  receiverId: null,
  receiverLabel: null,
  receiverName: null,
  projectId: PROJECTS[0]!.id,
  projectName: PROJECTS[0]!.name,
  payoutRequestId: null,
  dropCascadeOrigin: null,
  receiptUrl: null,
  notes: null,
  txDate: '2026-12-02T00:00:00.000Z',
  createdAt: '2026-12-02T00:00:00.000Z',
  updatedAt: '2026-12-02T00:00:00.000Z',
}
// D-PAY-SCOPE (fix round 5): the mapper names the payee on exactly the salary rows he may pay, and
// the Pay button follows that name, so his payable reminder carries it.
const SALARY = {
  ...MASKED,
  id: 'tx-manager-salary-1',
  type: 'SALARY',
  status: 'PENDING',
  receiverName: 'Payee Junior',
}
const IOU = {
  ...MASKED,
  id: 'tx-manager-iou-1',
  type: 'SENIOR_PENDING_PAYOUT',
  status: 'PENDING_PAYMENT',
}

async function openFinanceWith(page: Page, rows: unknown[]): Promise<void> {
  await mockAuthAs(page, MANAGER)
  await page.route(new RegExp(`${API_RE}/transactions(\\?.*)?$`), (r) =>
    r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(rows) }),
  )
  await page.goto('/finance')
  await expect(page).toHaveURL(/\/finance(\?|$)/, { timeout: 10_000 })
}

test.describe('MANAGER cash writes (PR 7b)', () => {
  test('the create dialog offers ADMIN_INCOME, SALARY and EXPENSE only', async ({ page }) => {
    await openFinanceWith(page, [])
    await page.getByTestId('finance-create-transaction-button').click()
    await expect(page.getByTestId('create-transaction-type-admin_income')).toBeVisible()
    await expect(page.getByTestId('create-transaction-type-salary')).toBeVisible()
    // Owner 2026-12-12 (#1629): a MANAGER books an EXPENSE on his own project.
    await expect(page.getByTestId('create-transaction-type-expense')).toBeVisible()
    for (const hidden of ['admin_transfer', 'manager_payout', 'dividend', 'senior_income']) {
      await expect(page.getByTestId(`create-transaction-type-${hidden}`)).toHaveCount(0)
    }
  })

  test('he pays a SALARY reminder from his own pocket only', async ({ page }) => {
    const uk = await loadMessages('uk')
    await openFinanceWith(page, [SALARY])
    // After mockAuthAs: a later route wins, and its finance mocks cover /transactions/*.
    let payload: Record<string, unknown> | undefined
    await page.route(`${API_GLOB}/transactions/${SALARY.id}/pay`, async (r) => {
      payload = r.request().postDataJSON() as Record<string, unknown>
      await r.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ ...SALARY, status: 'VALIDATED' }),
      })
    })
    await openRowMenu(page, SALARY.id)
    await page.getByTestId(`tx-row-pay-salary-${SALARY.id}`).click()

    const dialog = page.getByTestId('pay-salary-dialog')
    await expect(dialog.getByTestId(`pay-salary-account-admin-${MANAGER.id}`)).toContainText(
      assertInCatalog(uk, 'З вашого особистого рахунку'),
    )
    await expect(dialog.getByTestId('pay-salary-account-company')).toHaveCount(0)

    await dialog
      .getByTestId('receipt-input-url-field')
      .fill('https://etherscan.io/tx/0xabc123def456')
    await dialog.getByRole('button', { name: assertInCatalog(uk, 'Позначити як оплачено') }).click()
    await expect.poll(() => payload, { timeout: 10_000 }).toBeDefined()
    expect(payload).toMatchObject({ fundingSource: 'ADMIN_PERSONAL', payerAdminId: MANAGER.id })
  })

  test('he settles a company IOU of his snapshot from his own pocket only', async ({ page }) => {
    let payload: Record<string, unknown> | undefined
    await page.route(
      `${API_GLOB}/pending-settlements/by-source-transaction/${IOU.id}/settle-company`,
      async (r) => {
        payload = r.request().postDataJSON() as Record<string, unknown>
        await r.fulfill({ status: 200, contentType: 'application/json', body: '{}' })
      },
    )
    await openFinanceWith(page, [IOU])
    await openRowMenu(page, IOU.id)
    await page.getByTestId(`tx-row-settle-senior-payout-${IOU.id}`).click()

    await expect(page.getByTestId(`settle-senior-account-admin-${MANAGER.id}`)).toBeVisible()
    await expect(page.getByTestId('settle-senior-account-company')).toHaveCount(0)

    await page.getByTestId('receipt-input-url-field').fill('https://etherscan.io/tx/0xabc123def456')
    await page.getByTestId('settle-senior-submit').click()
    await expect.poll(() => payload, { timeout: 10_000 }).toBeDefined()
    expect(payload).toMatchObject({ fundingSource: 'ADMIN_PERSONAL', payerAdminId: MANAGER.id })
  })

  // Owner decision 2026-12-08 (fix round 7): a row that already carries a receipt he did not bind
  // (`payKeepsReceipt`) is paid / settled without one; the existing receipt stays on the row.
  test('he pays a salary that keeps an existing receipt without sending one', async ({ page }) => {
    const uk = await loadMessages('uk')
    await openFinanceWith(page, [{ ...SALARY, payKeepsReceipt: true }])
    let payload: Record<string, unknown> | undefined
    await page.route(`${API_GLOB}/transactions/${SALARY.id}/pay`, async (r) => {
      payload = r.request().postDataJSON() as Record<string, unknown>
      await r.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ ...SALARY, status: 'VALIDATED' }),
      })
    })
    await openRowMenu(page, SALARY.id)
    await page.getByTestId(`tx-row-pay-salary-${SALARY.id}`).click()

    const dialog = page.getByTestId('pay-salary-dialog')
    await expect(dialog.getByTestId('pay-salary-receipt-kept')).toContainText(
      assertInCatalog(uk, 'Чек уже додано — він залишиться без змін. Новий додавати не потрібно.'),
    )
    await expect(dialog.getByTestId('receipt-input-url-field')).toHaveCount(0)
    await dialog.getByRole('button', { name: assertInCatalog(uk, 'Позначити як оплачено') }).click()
    await expect.poll(() => payload, { timeout: 10_000 }).toBeDefined()
    expect(payload).not.toHaveProperty('receiptDocumentId')
    expect(payload).not.toHaveProperty('receiptExternalUrl')
  })

  test('he settles an IOU that keeps an existing receipt without sending one', async ({ page }) => {
    let payload: Record<string, unknown> | undefined
    await page.route(
      `${API_GLOB}/pending-settlements/by-source-transaction/${IOU.id}/settle-company`,
      async (r) => {
        payload = r.request().postDataJSON() as Record<string, unknown>
        await r.fulfill({ status: 200, contentType: 'application/json', body: '{}' })
      },
    )
    await openFinanceWith(page, [{ ...IOU, payKeepsReceipt: true }])
    await openRowMenu(page, IOU.id)
    await page.getByTestId(`tx-row-settle-senior-payout-${IOU.id}`).click()

    await expect(page.getByTestId('settle-senior-receipt-kept')).toBeVisible()
    await expect(page.getByTestId('receipt-input-url-field')).toHaveCount(0)
    await page.getByTestId('settle-senior-submit').click()
    await expect.poll(() => payload, { timeout: 10_000 }).toBeDefined()
    expect(payload).not.toHaveProperty('receiptDocumentId')
    expect(payload).not.toHaveProperty('receiptExternalUrl')
  })
})
