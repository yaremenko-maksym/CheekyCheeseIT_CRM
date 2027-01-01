/**
 * manager-cash-writes.spec.ts — manager-role plan PR 7b part 1, web side (task item 5).
 *
 * A MANAGER reaches the forms the API now allows him, and nothing else:
 *   - the create dialog offers ADMIN_INCOME, SALARY and EXPENSE (owner 2026-12-12, #1629) only;
 *   - "Розрахуватися" on a SALARY reminder and on a company IOU of his snapshot opens the dialog
 *     with himself as the default payer (ADMIN_PERSONAL) — never the company account;
 *   - manager finance parity (D2 / D4 / D-WEB): he may pick an active ADMIN from
 *     `/finance/cash-parties` as the payer, and his expense scope is PROJECT or MANAGER_SETTLEMENT
 *     locked to himself.
 *
 * Mock-based: who may write which row is proved over real HTTP by the
 * `apps/api/src/finance/manager-cash-*.rbac.integration.spec.ts` specs. His rows arrive masked
 * (`mapTxForManager`: party ids, names and `dropCascadeOrigin` are null), as below.
 */

import { test, expect, type Page } from '@playwright/test'
import { USERS, PROJECTS, mockAuthAs, API_GLOB, API_RE, uniqueExplorerTxUrl } from './fixtures'
import { loadMessages, assertInCatalog } from '../fixtures/catalog'
import type { MockUser } from './fixtures/mock-data'
import { openRowMenu } from './fixtures/row-menu'
import { openKindPicker, pickKind } from '../fixtures/pick-kind'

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

// Manager finance parity (D-API): `GET /finance/cash-parties` — the active ADMINs he may name as
// the paying party (`cashPartiesResponseSchema`: id + displayName only).
const ADMINS = [
  { id: 'a0000000-0000-4000-8000-0000000000a1', displayName: 'Owner Admin' },
  { id: 'a0000000-0000-4000-8000-0000000000a2', displayName: 'Second Admin' },
]

async function mockCashParties(page: Page): Promise<void> {
  await page.route(`${API_GLOB}/finance/cash-parties`, (r) =>
    r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(ADMINS) }),
  )
}

/** The payer list grows when the parties arrive and moves the submit button: wait before pressing it. */
async function payersLoaded(page: Page): Promise<void> {
  await expect(page.locator('[data-testid*="-account-admin-"]')).toHaveCount(1 + ADMINS.length)
}

async function openFinanceWith(page: Page, rows: unknown[]): Promise<void> {
  await mockAuthAs(page, MANAGER)
  await mockCashParties(page)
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
    await openKindPicker(page)
    await expect(page.getByTestId('create-transaction-type-admin_income')).toBeVisible()
    await expect(page.getByTestId('create-transaction-type-salary')).toBeVisible()
    // Owner 2026-12-12 (#1629): a MANAGER books an EXPENSE on his own project.
    await expect(page.getByTestId('create-transaction-type-expense')).toBeVisible()
    for (const hidden of ['admin_transfer', 'manager_payout', 'senior_income']) {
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
    await payersLoaded(page)

    const dialog = page.getByTestId('pay-salary-dialog')
    await expect(dialog.getByTestId(`pay-salary-account-admin-${MANAGER.id}`)).toContainText(
      assertInCatalog(uk, 'З вашого особистого рахунку'),
    )

    await dialog.getByTestId('receipt-input-url-field').fill(uniqueExplorerTxUrl())
    await dialog.getByRole('button', { name: assertInCatalog(uk, 'Позначити як оплачено') }).click()
    await expect.poll(() => payload, { timeout: 10_000 }).toBeDefined()
    expect(payload).toMatchObject({ fundingSource: 'ADMIN_PERSONAL', payerAdminId: MANAGER.id })
  })

  test('he settles a company IOU of his snapshot from his own pocket only', async ({ page }) => {
    let payload: Record<string, unknown> | undefined
    await page.route(
      `${API_GLOB}/pending-settlements/by-source-transaction/${IOU.id}/settle-admin`,
      async (r) => {
        payload = r.request().postDataJSON() as Record<string, unknown>
        await r.fulfill({ status: 200, contentType: 'application/json', body: '{}' })
      },
    )
    await openFinanceWith(page, [IOU])
    await openRowMenu(page, IOU.id)
    await page.getByTestId(`tx-row-settle-senior-payout-${IOU.id}`).click()
    await payersLoaded(page)

    await expect(page.getByTestId(`settle-senior-account-admin-${MANAGER.id}`)).toBeVisible()

    await page.getByTestId('receipt-input-url-field').fill(uniqueExplorerTxUrl())
    await page.getByTestId('settle-senior-submit').click()
    await expect.poll(() => payload, { timeout: 10_000 }).toBeDefined()
    expect(payload).toMatchObject({ fundingSource: 'ADMIN_PERSONAL', payerAdminId: MANAGER.id })
  })

  // Backlog 283: the day limits of the calendar itself (`DatePickerField`), both ends included.
  test('the settle date offers the days from the debt to today and no other', async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-12-12T10:00:00.000Z'))
    await openFinanceWith(page, [IOU])
    await openRowMenu(page, IOU.id)
    await page.getByTestId(`tx-row-settle-senior-payout-${IOU.id}`).click()
    await page.getByTestId('settle-senior-txdate').click()
    const calendar = page.getByRole('grid')
    const day = (n: number) =>
      calendar
        .locator('[role="gridcell"]:not([data-outside="true"]) button')
        .filter({ hasText: new RegExp(`^${n}$`) })
    await expect(day(1)).toBeDisabled()
    await expect(day(2)).toBeEnabled()
    await expect(day(12)).toBeEnabled()
    await expect(day(13)).toBeDisabled()

    await day(5).click()
    await expect(calendar).toBeHidden()
    await expect(page.getByTestId('settle-senior-txdate')).toContainText('05 груд. 2026')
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
    await payersLoaded(page)

    const dialog = page.getByTestId('pay-salary-dialog')
    await expect(dialog.getByTestId('pay-salary-receipt-kept')).toContainText(
      assertInCatalog(uk, 'Чек уже додано, він залишиться без змін. Новий додавати не потрібно.'),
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
      `${API_GLOB}/pending-settlements/by-source-transaction/${IOU.id}/settle-admin`,
      async (r) => {
        payload = r.request().postDataJSON() as Record<string, unknown>
        await r.fulfill({ status: 200, contentType: 'application/json', body: '{}' })
      },
    )
    await openFinanceWith(page, [{ ...IOU, payKeepsReceipt: true }])
    await openRowMenu(page, IOU.id)
    await page.getByTestId(`tx-row-settle-senior-payout-${IOU.id}`).click()
    await payersLoaded(page)

    await expect(page.getByTestId('settle-senior-receipt-kept')).toBeVisible()
    await expect(page.getByTestId('receipt-input-url-field')).toHaveCount(0)
    await page.getByTestId('settle-senior-submit').click()
    await expect.poll(() => payload, { timeout: 10_000 }).toBeDefined()
    expect(payload).not.toHaveProperty('receiptDocumentId')
    expect(payload).not.toHaveProperty('receiptExternalUrl')
  })

  // Manager finance parity (D2 / D-WEB): his payer picker is himself first, then the active ADMINs
  // from `/finance/cash-parties`; picking an ADMIN sends that ADMIN as the paying party.
  test('manager pays a salary with an ADMIN as the payer', async ({ page }) => {
    const uk = await loadMessages('uk')
    await openFinanceWith(page, [SALARY])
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
    await payersLoaded(page)

    const dialog = page.getByTestId('pay-salary-dialog')
    const payers = dialog.locator('[data-testid^="pay-salary-account-admin-"]')
    await expect(payers).toHaveCount(3)
    await expect(payers.nth(0)).toHaveAttribute(
      'data-testid',
      `pay-salary-account-admin-${MANAGER.id}`,
    )
    await expect(payers.nth(0)).toContainText(MANAGER.displayName)
    await expect(payers.nth(0)).toContainText(assertInCatalog(uk, 'З вашого особистого рахунку'))
    for (const [i, admin] of ADMINS.entries()) {
      await expect(payers.nth(i + 1)).toHaveAttribute(
        'data-testid',
        `pay-salary-account-admin-${admin.id}`,
      )
      await expect(payers.nth(i + 1)).toContainText(admin.displayName)
      await expect(payers.nth(i + 1)).toContainText(
        assertInCatalog(uk, 'З особистого рахунку партнера'),
      )
    }

    await dialog.getByTestId(`pay-salary-account-admin-${ADMINS[0]!.id}`).click()
    await dialog.getByTestId('receipt-input-url-field').fill(uniqueExplorerTxUrl())
    await dialog.getByRole('button', { name: assertInCatalog(uk, 'Позначити як оплачено') }).click()
    await expect.poll(() => payload, { timeout: 10_000 }).toBeDefined()
    expect(payload).toMatchObject({
      fundingSource: 'ADMIN_PERSONAL',
      payerAdminId: ADMINS[0]!.id,
    })
  })

  // Manager finance parity (D4 / D-WEB): a MANAGER's expense is PROJECT or MANAGER_SETTLEMENT
  // locked to himself — no GENERAL, no manager picker; the payer list holds himself + ADMINs only.
  test('manager expense: MANAGER_SETTLEMENT is locked to himself', async ({ page }) => {
    const uk = await loadMessages('uk')
    await openFinanceWith(page, [])
    await page.getByTestId('finance-create-transaction-button').click()
    await pickKind(page, 'expense')

    const scope = page.getByTestId('create-transaction-expense-scope-trigger')
    await expect(scope).toContainText(assertInCatalog(uk, 'Мій проєкт'))
    await scope.click()
    const scopeOptions = page.getByRole('option')
    await expect(scopeOptions).toHaveCount(2)
    await expect(scopeOptions.nth(0)).toHaveText(assertInCatalog(uk, 'Мій проєкт'))
    await expect(scopeOptions.nth(1)).toHaveText(assertInCatalog(uk, 'Без проєкту'))
    await scopeOptions.nth(1).click()

    await expect(scope).toContainText(assertInCatalog(uk, 'Без проєкту'))
    await expect(page.getByTestId('create-transaction-expense-kind-trigger')).toBeVisible()
    await expect(page.getByTestId('manager-payout-receiver-trigger')).toHaveCount(0)

    await page.getByTestId('create-transaction-expense-payer-trigger').click()
    const payerOptions = page.getByRole('option')
    await expect(payerOptions).toHaveCount(1 + ADMINS.length)
    await expect(payerOptions.nth(0)).toContainText(MANAGER.displayName)
    for (const [i, admin] of ADMINS.entries()) {
      await expect(payerOptions.nth(i + 1)).toHaveText(admin.displayName)
    }
  })
})
