/**
 * transaction-sheet.spec.ts (Task 1.3, slice 2): the receipt of the add-transaction sheet, and the
 * sheet as a panel beside the list from 1440 px. Real API; only a failure is put in its way.
 */
import {
  test,
  expect,
  API_RE,
  REAL_API_BASE,
  SEED_ADMIN_EMAIL,
  SEED_EMAILS,
  findUserByEmailViaApi,
  loginViaApi,
  uniqueExplorerTxUrl,
} from '../../fixtures'
import type { Page } from '@playwright/test'
import { pickKind } from '../../../fixtures/pick-kind'
import { jsonValid } from '../../fixtures/route-helpers'
import { apiErrorEnvelopeSchema } from '../../../../../packages/shared/src/schemas/api-errors'

const EXPENSE_ROUTE = new RegExp(`${API_RE}/transactions/expense$`)
const DOCUMENT_ROUTE = new RegExp(`${API_RE}/documents$`)
const REFUSED = { statusCode: 400, code: 'GENERIC', message: 'refused' }
const PHOTO = {
  name: 'receipt.png',
  mimeType: 'image/png',
  buffer: Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64',
  ),
}

const sheet = (page: Page) => page.getByTestId('create-transaction-dialog')
const amount = (page: Page) => sheet(page).getByTestId('amount-currency-amount-input')
const receipt = (page: Page) => sheet(page).getByTestId('receipt-file')
const submit = (page: Page) => sheet(page).getByTestId('create-transaction-submit')
const pickPhoto = (page: Page) => sheet(page).getByTestId('receipt-input-file').setInputFiles(PHOTO)

async function openSheet(page: Page) {
  await page.getByTestId('finance-create-transaction-button').click()
  await expect(sheet(page)).toBeVisible()
}

test.beforeEach(async ({ page }) => {
  await loginViaApi(page, SEED_ADMIN_EMAIL)
  await page.goto('/finance')
})
test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }))

test('the file outlives a failed save and goes with the next one', async ({ page }) => {
  const sent: Array<{ receiptDocumentId?: string }> = []
  await page.route(EXPENSE_ROUTE, async (route) => {
    sent.push(route.request().postDataJSON() as { receiptDocumentId?: string })
    // The first try is refused before the server sees it.
    return sent.length === 1
      ? jsonValid(route, apiErrorEnvelopeSchema, REFUSED, 400)
      : route.continue()
  })
  let uploads = 0
  page.on('request', (r) => {
    if (r.method() === 'POST' && DOCUMENT_ROUTE.test(r.url())) uploads += 1
  })

  await openSheet(page)
  await pickKind(sheet(page), 'expense')
  await amount(page).fill('17')
  await sheet(page).getByTestId('create-transaction-expense-category-suggestion-0').click()
  await pickPhoto(page)
  await expect(receipt(page)).not.toContainText('%')
  await submit(page).click()
  await expect(sheet(page)).toBeHidden()

  const draft = page.getByTestId('draft-row')
  await expect(draft).toHaveAttribute('data-phase', 'failed')
  await draft.click()
  await expect(receipt(page)).toBeVisible()
  await submit(page).click()
  await expect.poll(() => sent.length).toBe(2)
  await expect(sheet(page)).toBeHidden()
  await expect(draft).toHaveCount(0)

  expect(uploads).toBe(1)
  expect(sent[0]!.receiptDocumentId).toBeTruthy()
  expect(sent[1]!.receiptDocumentId).toBe(sent[0]!.receiptDocumentId)
})

test('an upload that failed says so and is repeated; the slot keeps its place', async ({
  page,
}) => {
  let tries = 0
  await page.route(DOCUMENT_ROUTE, (route) => {
    if (route.request().method() !== 'POST') return route.continue()
    tries += 1
    return tries === 1 ? route.abort('connectionreset') : route.continue()
  })
  await openSheet(page)
  // Below the amount, not on the screen: Playwright may scroll the form to press a button.
  const top = () =>
    sheet(page).evaluate((el) => {
      const y = (id: string) => el.querySelector(`[data-testid="${id}"]`)!.getBoundingClientRect().y
      return Math.round(y('receipt-block') - y('amount-currency-amount-input'))
    })
  // The fallback font is half a pixel higher; the place is asked once the page has its own.
  await page.evaluate(() => document.fonts.ready.then(() => {}))
  const before = await top()
  await pickPhoto(page)
  await expect(sheet(page).getByTestId('create-transaction-error-receipt')).toBeVisible()
  await sheet(page).getByTestId('receipt-retry').click()
  await expect(sheet(page).getByTestId('receipt-remove')).toBeVisible()
  await expect(receipt(page)).not.toContainText('%')
  await expect(sheet(page).getByTestId('create-transaction-error-receipt')).toHaveCount(0)
  expect(tries).toBe(2)
  expect(await top()).toBe(before)
})

test.describe('from 1440 px the sheet stands beside the list', () => {
  test.use({ viewport: { width: 1440, height: 900 } })
  const row = (page: Page) => page.locator('tr[data-tx-id]').first()
  const detail = (page: Page) => page.getByTestId('finance-detail-docked')
  const ask = (page: Page) => page.getByTestId('create-transaction-dirty-close')

  test('the list stays in view and a row takes the place of an untouched form', async ({
    page,
  }) => {
    await expect(row(page)).toBeVisible()
    await openSheet(page)
    await expect(async () => {
      const list = (await page.getByTestId('finance-create-transaction-button').boundingBox())!
      const panel = (await sheet(page).boundingBox())!
      expect(panel.width).toBe(480)
      expect(list.x + list.width).toBeLessThanOrEqual(panel.x)
    }).toPass()
    await row(page).click()
    await expect(sheet(page)).toBeHidden()
    await expect(detail(page)).toBeVisible()
    await expect(ask(page)).toHaveCount(0)
  })

  test('after a payment the open detail shows the paid row and offers no second payment', async ({
    page,
  }) => {
    const junior = await findUserByEmailViaApi(page, SEED_EMAILS.juniorA)
    const created = await page.request.post(`${REAL_API_BASE}/api/transactions/salary`, {
      data: {
        receiverId: junior!.id,
        amount: 321,
        currency: 'USD',
        salaryMonth: '2031-05',
        idempotencyKey: crypto.randomUUID(),
      },
    })
    expect(created.ok()).toBe(true)
    const { id } = (await created.json()) as { id: string }
    const read = page.waitForResponse((r) => r.url().endsWith(`/transactions/${id}`))
    await page.goto(`/finance?tx=${id}`)
    await read
    await expect(detail(page).getByTestId('detail-status')).toHaveText('Очікує оплати')
    await expect(page.getByTestId(`tx-row-${id}`).getByTestId(/^tx-status-badge-/)).toHaveCount(1)
    const pay = detail(page).getByTestId('row-action-salary')
    await pay.click()
    const form = page.getByTestId('pay-salary-dialog')
    // The form opens in USDT: its receipt is a link to the transfer.
    await form.getByTestId('receipt-input-url-field').fill(uniqueExplorerTxUrl())
    await form.getByTestId('pay-salary-submit').click()
    await expect(form).toHaveCount(0)
    await expect(detail(page).getByTestId('detail-status')).toHaveText('Оплачено')
    await expect(pay).toHaveCount(0)
    // The row has the paid amount; a paid row draws no status.
    const paidRow = page.getByTestId(`tx-row-${id}`)
    await expect(paidRow).toContainText('321,00 USDT')
    await expect(paidRow.getByTestId(/^tx-status-badge-/)).toHaveCount(0)
    const saved = await page.request.get(`${REAL_API_BASE}/api/transactions/${id}`)
    expect(((await saved.json()) as { status: string }).status).toBe('PAID')
  })

  test('with input the search, the filters and the sorting work, and the form stays', async ({
    page,
  }) => {
    await openSheet(page)
    await amount(page).fill('42')
    const toolbar = page.getByTestId('finance-toolbar')
    // Nothing of the filter row is cut beside the panel.
    const cut = await toolbar.evaluate((el) => el.scrollWidth - el.clientWidth)
    expect(cut).toBeLessThanOrEqual(0)
    await toolbar.getByRole('combobox').last().click()
    await page.getByRole('option', { name: 'Очікує валідації або оплати' }).click()
    await expect(page).toHaveURL(/status=PENDING/)
    await page.getByRole('button', { name: 'Сортування: Сума' }).click()
    await expect(page).toHaveURL(/sort=/)
    // Digits only: the router writes them as a JSON string, so a reload reads a text, not a number.
    const NO_SUCH = '909090909090'
    const found = page.getByText(/Нічого не знайдено/)
    await toolbar.getByRole('searchbox').fill(NO_SUCH)
    await expect(page).toHaveURL(new RegExp(`q=%22${NO_SUCH}%22`))
    await expect(found.first()).toBeVisible()
    await expect(ask(page)).toHaveCount(0)
    await expect(amount(page)).toHaveValue('42,00')

    await page.reload()
    await expect(toolbar.getByRole('searchbox')).toHaveValue(NO_SUCH)
    await expect(found.first()).toBeVisible()
  })

  test('with input another row and another page ask first, and a yes takes the person there', async ({
    page,
  }) => {
    await openSheet(page)
    await amount(page).fill('42')
    await row(page).click()
    await page.getByTestId('create-transaction-dirty-close-safe').click()
    await expect(amount(page)).toHaveValue('42,00')
    await expect(detail(page)).toHaveCount(0)
    await page.getByRole('link', { name: 'Проєкти' }).click()
    await page.getByTestId('create-transaction-dirty-close-safe').click()
    await expect(page).toHaveURL(/\/finance/)
    await expect(amount(page)).toHaveValue('42,00')
    await row(page).click()
    await page.getByTestId('create-transaction-dirty-close-act').click()
    await expect(sheet(page)).toBeHidden()
    await expect(detail(page)).toBeVisible()

    await page.getByTestId('finance-create-transaction-button').click()
    await amount(page).fill('43')
    await page.getByRole('link', { name: 'Проєкти' }).click()
    await page.getByTestId('create-transaction-dirty-close-act').click()
    await expect(page).toHaveURL(/\/projects/)
  })

  test('a resize across 1440 px loses no input', async ({ page }) => {
    await openSheet(page)
    await amount(page).fill('42')
    await pickPhoto(page)
    await expect(receipt(page)).not.toContainText('%')
    for (const [width, docked] of [
      [1300, 0],
      [1440, 1],
    ] as const) {
      await page.setViewportSize({ width, height: 900 })
      await expect(sheet(page).and(page.locator('[data-docked="true"]'))).toHaveCount(docked)
      // «42» with the focus, «42,00» at rest.
      await expect(amount(page)).toHaveValue(/^42(,00)?$/)
      await expect(receipt(page)).toBeVisible()
    }
  })
})
