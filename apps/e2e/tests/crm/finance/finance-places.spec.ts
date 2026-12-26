/**
 * finance-places.spec.ts: places and sizes of the finance page that no unit test can see: the columns
 * of the table, what stands still while the rows load, the create button of the phone, the close
 * button of a dialog, the messages. Mocked: only the page's own layout is asked.
 */
import { test, expect, API_RE, USERS, mockAuthAs } from '../../fixtures'
import type { Locator, Page } from '@playwright/test'
import { jsonValid } from '../../fixtures/route-helpers'
import { apiErrorEnvelopeSchema } from '../../../../../packages/shared/src/schemas/api-errors'
import { transactionSchema } from '../../../../../packages/shared/src/schemas/finance/transaction'

const idOf = (i: number) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`
const at = '2026-11-28T00:00:00.000Z'
const row = (i: number, over: object = {}) => ({
  id: idOf(i),
  type: 'SALARY',
  status: 'PENDING',
  amount: '2150.00',
  currency: 'USD',
  senderId: null,
  senderName: null,
  senderLabel: 'COMPANY',
  receiverId: USERS.junior.id,
  receiverName: `Розробник ${i}`,
  receiverLabel: null,
  projectId: idOf(999),
  projectName: 'Платформа обліку навчальних матеріалів',
  receiptDocumentId: null,
  receiptExternalUrl: null,
  seniorSharePercent: null,
  createdBy: USERS.admin.id,
  txFromAddress: null,
  notes: null,
  salaryMonth: null,
  txHash: null,
  rejectionReason: null,
  payoutRequestId: null,
  validatedBy: null,
  validatedAt: null,
  txDate: at,
  createdAt: at,
  updatedAt: at,
  ...over,
})
const REFUSED = { statusCode: 400, code: 'GENERIC', message: 'refused' }
const RATES = new RegExp(`${API_RE}/finance/exchange-rate`)

async function open(
  page: Page,
  rows: ReturnType<typeof row>[],
  hold?: Promise<void>,
  ratesFail = false,
) {
  await mockAuthAs(page, USERS.admin)
  if (ratesFail)
    await page.route(RATES, (r) =>
      jsonValid(r, apiErrorEnvelopeSchema, { ...REFUSED, statusCode: 503 }, 503),
    )
  await page.route(new RegExp(`${API_RE}/transactions(\\?.*)?$`), async (r) => {
    await hold
    await jsonValid(r, transactionSchema.array(), rows)
  })
  await page.route(new RegExp(`${API_RE}/transactions/[0-9a-f-]{36}$`), (r) => {
    const asked = rows.find((x) => r.request().url().endsWith(x.id))
    return r.request().method() === 'GET' ? jsonValid(r, transactionSchema, asked) : r.fallback()
  })
  await page.goto('/finance')
}
const box = async (l: Locator) => (await l.boundingBox())!

const TYPES = [
  ['SENIOR_INCOME', 'VALIDATED'],
  ['SENIOR_PENDING_PAYOUT', 'PENDING_PAYMENT'],
  ['SENIOR_PAID', 'PAID'],
  ['PAYOUT_ADMIN', 'PAID'],
  ['PAYOUT_DROP', 'PAID'],
  ['DROP_PENDING_PAYOUT', 'PENDING_PAYMENT'],
  ['EXPENSE', 'PAID'],
  ['MANAGER_PAYOUT', 'PENDING_CASH_CONFIRM'],
] as const

for (const width of [1024, 1280, 1440, 1920])
  test(`${width}: every cell keeps its text, and a long status costs one line at most`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 })
    await open(
      page,
      TYPES.map(([type, status], i) =>
        row(i + 1, { type, status, amount: '123456789.12', currency: 'USDT' }),
      ),
    )
    const rows = page.locator('tr[data-tx-id]')
    await expect(rows).toHaveCount(TYPES.length)
    const spills = await rows.locator('td').evaluateAll((cells) =>
      cells
        .filter((cell) => {
          const text = document.createRange()
          text.selectNodeContents(cell)
          const [t, c] = [text.getBoundingClientRect(), cell.getBoundingClientRect()]
          return t.width > 0 && (t.right > c.right + 0.5 || t.left < c.left - 0.5)
        })
        .map((cell) => cell.textContent),
    )
    expect(spills).toEqual([])
    const heights = await rows.evaluateAll((all) =>
      all.map((el) => (el as HTMLElement).offsetHeight),
    )
    const longest = heights.pop()!
    expect(new Set(heights).size).toBe(1)
    // The longest status stands under the name where both do not fit: one more line, never a column of letters.
    expect(longest).toBeLessThanOrEqual(heights[0]! + 24)
  })

test('1440: the toolbar and the head of the table stand still when the rows come', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  let bring = () => {}
  const held = new Promise<void>((done) => (bring = done))
  await open(page, [row(1), row(2)], held)
  const heads = page.getByRole('columnheader')
  const tools = page.getByTestId('finance-toolbar').getByRole('combobox')
  await expect(heads).toHaveCount(7)
  const places = async () => ({
    heads: await heads.evaluateAll((all) => all.map((el) => el.getBoundingClientRect().toJSON())),
    tools: await tools.evaluateAll((all) => all.map((el) => el.getBoundingClientRect().toJSON())),
  })
  const before = await places()
  expect(before.tools.length).toBeGreaterThan(0)
  bring()
  await expect(page.getByTestId(`tx-row-${idOf(1)}`)).toBeVisible()
  expect(await places()).toEqual(before)
})

for (const width of [320, 375])
  test(`${width}: the create button stands above the tab bar and opens the form`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 720 })
    await open(
      page,
      Array.from({ length: 30 }, (_, i) => row(i + 1)),
    )
    await expect(page.getByTestId('finance-list-row').first()).toBeVisible()
    const button = page.getByTestId('finance-create-transaction-button')
    await expect(button).toHaveCount(1)
    const [b, tabs] = [await box(button), await box(page.locator('[data-shell-tab-bar]'))]
    expect(b.height).toBeGreaterThanOrEqual(44)
    // The page may scroll beside a bar that takes room (Linux) or over one that does not (macOS).
    const scrollbar = await button.evaluate((el) => {
      let taken = 0
      for (let up = el.parentElement; up; up = up.parentElement)
        if (/auto|scroll/.test(getComputedStyle(up).overflowY))
          taken = Math.max(taken, up.offsetWidth - up.clientWidth)
      return taken
    })
    expect(b.width).toBe(width - 32 - scrollbar)
    expect(b.y + b.height).toBeLessThanOrEqual(tabs.y)
    await page.getByTestId('finance-list-row').last().scrollIntoViewIfNeeded()
    expect((await box(button)).y).toBe(b.y)
    await button.click()
    await page.getByTestId('create-transaction-kind-trigger').click()
    await expect(page.getByTestId('create-transaction-type-expense')).toBeVisible()
  })

test.describe('by touch', () => {
  test.use({ hasTouch: true, isMobile: true })
  for (const width of [320, 768])
    test(`${width}: the close button of a dialog is 44 px and clear of the title`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 900 })
      await open(page, [row(1, { salaryMonth: '2026-11' })])
      await page.getByTestId('finance-list-row').getByRole('button').first().tap()
      await page.getByTestId('row-action-salary').tap()
      const dialog = page.getByTestId('pay-salary-dialog')
      await expect(dialog).toBeVisible()
      await page.waitForTimeout(400)
      const close = await box(dialog.getByTestId('dialog-close'))
      expect([close.width, close.height]).toEqual([44, 44])
      const title = await box(dialog.getByRole('heading'))
      expect(title.x + title.width).toBeLessThanOrEqual(close.x)
    })
  test('768: a row with actions has their menu', async ({ page }) => {
    await page.setViewportSize({ width: 768, height: 900 })
    await open(page, [row(1), row(2)])
    const menus = page.getByTestId(/^tx-row-menu-/)
    await expect(menus).toHaveCount(2)
    expect((await box(menus.first())).height).toBeGreaterThanOrEqual(44)
    await menus.first().tap()
    await expect(page.getByTestId(`tx-row-pay-salary-${idOf(1)}`)).toBeVisible()
  })
})

for (const width of [375, 1440])
  test(`${width}: without rates the page says so and asks again`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    await open(page, [row(1, { currency: 'EUR' })], undefined, true)
    const notice = page.getByTestId('finance-rates-unavailable')
    await expect(notice).toBeVisible({ timeout: 20_000 })
    await page.unroute(RATES)
    await notice.getByRole('button').click()
    await expect(notice).toHaveCount(0)
    await expect(page.getByTestId('finance-page')).toContainText('≈')
  })

test('1440: a refused validation is told above the buttons, not under them', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 700 })
  const income = row(1, { type: 'SENIOR_INCOME', notes: 'Нотатка '.repeat(40) })
  await open(page, [income])
  await page.route(new RegExp(`${API_RE}/transactions/${idOf(1)}/validate$`), (r) =>
    jsonValid(r, apiErrorEnvelopeSchema, REFUSED, 400),
  )
  await page.getByTestId(`tx-row-menu-${idOf(1)}`).click()
  await page.getByTestId(`tx-row-validate-${idOf(1)}`).click()
  const dialog = page.getByTestId('validate-transaction-dialog')
  await page.waitForTimeout(600)
  await dialog.getByTestId('validate-transaction-confirm').click()
  await page.waitForTimeout(600)
  await page.getByTestId('validate-confirm-ok').click()
  const told = dialog.getByRole('alert')
  await expect(told).toBeVisible()
  const [t, button] = [
    await box(told),
    await box(dialog.getByTestId('validate-transaction-cancel')),
  ]
  expect(t.y + t.height).toBeLessThanOrEqual(button.y)
  await expect(told).toBeInViewport({ ratio: 1 })
})

test('375: a message takes no press for its first half second, then opens the row', async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 720 })
  await open(page, [row(1)])
  let gone = false
  const deletedRow = { ...row(1), deletedAt: at, deletedBy: USERS.admin.id }
  await page.route(new RegExp(`${API_RE}/transactions/${idOf(1)}(\\?.*)?$`), (r) => {
    if (r.request().method() !== 'DELETE') return r.fallback()
    gone = true
    return r.fulfill({ status: 204 })
  })
  await page.route(new RegExp(`${API_RE}/transactions(\\?.*)?$`), (r) => {
    if (!gone) return r.fallback()
    const isAsked = r.request().url().includes('eleted=')
    return jsonValid(r, transactionSchema.array(), isAsked ? [deletedRow] : [])
  })
  await page.getByTestId('finance-list-row').getByRole('button').first().click()
  await page.getByTestId('row-action-more').click()
  await page.getByTestId('row-action-delete').click()
  await page.waitForTimeout(600)
  await page.getByTestId('delete-tx-reason-input').fill('помилка')
  await page.getByTestId('delete-tx-confirm-button').click()
  const message = page.getByTestId('floating-stack').getByRole('group')
  await expect(message).toContainText(/2\s150,00\sUSD, Розробник 1/)
  const hit = () => message.getByRole('button').evaluate((el) => getComputedStyle(el).pointerEvents)
  expect(await hit()).toBe('none')
  await expect.poll(hit).toBe('auto')
  await message.getByRole('button').click()
  await expect(page).toHaveURL(/deleted=/)
  await expect(page.getByTestId('transaction-detail-page')).toBeVisible()
})
