/**
 * finance-places.spec.ts: places and sizes of the finance page that no unit test can see: the columns
 * of the table, what stands still while the rows load, the create button of the phone, the close
 * button of a dialog, the messages. Mocked: only the page's own layout is asked.
 */
import { test, expect, API_RE, USERS, mockAuthAs } from '../../fixtures'
import type { Locator, Page } from '@playwright/test'
import { mockRolePages } from '../../fixtures/role-pages'
import { jsonValid } from '../../fixtures/route-helpers'
import { pickKind } from '../../../fixtures/pick-kind'
import { apiErrorEnvelopeSchema } from '../../../../../packages/shared/src/schemas/api-errors'
import {
  dropSelfSummarySchema,
  paginatedDropIncomesSchema,
} from '../../../../../packages/shared/src/schemas/finance/reports'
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
  user = USERS.admin,
) {
  await mockAuthAs(page, user)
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
/** Measured in the font of the page: a line in the stand-in one has another height. */
const box = async (l: Locator) => {
  await l.page().evaluate(() => document.fonts.ready.then(() => undefined))
  return (await l.boundingBox())!
}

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

for (const width of [1280, 1440])
  test(`${width}: the toolbar and the head of the table stand still when the rows come`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 })
    let bring = () => {}
    const held = new Promise<void>((done) => (bring = done))
    await open(page, [row(1), row(2, { type: 'SENIOR_INCOME' })], held)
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
    await page.waitForTimeout(400)
    const heights = await page
      .getByRole('menuitem')
      .evaluateAll((all) => all.map((el) => el.getBoundingClientRect().height))
    expect(heights.length).toBeGreaterThan(2)
    expect(Math.min(...heights)).toBeGreaterThanOrEqual(44)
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

test.describe('by touch, 375', () => {
  test.use({ viewport: { width: 375, height: 720 }, hasTouch: true, isMobile: true })
  test('375: a message takes no press for its first half second, then opens the row', async ({
    page,
  }) => {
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
    await page.getByTestId('finance-list-row').getByRole('button').first().tap()
    await page.getByTestId('row-action-more').tap()
    await page.getByTestId('row-action-delete').tap()
    await page.waitForTimeout(600)
    await page.getByTestId('delete-tx-reason-input').fill('помилка')
    await page.getByTestId('delete-tx-confirm-button').tap()
    const message = page.getByTestId('floating-stack').getByRole('group')
    await expect(message).toContainText(/2\s150,00\sUSD, Розробник 1/)
    const action = message.getByRole('button')
    const hit = () => action.evaluate((el) => getComputedStyle(el).pointerEvents)
    expect(await hit()).toBe('none')
    // The second tap of a double tap.
    const { x, y, width, height } = await box(action)
    await page.touchscreen.tap(x + width / 2, y + height / 2)
    await expect.poll(hit).toBe('auto')
    await expect(message).toBeVisible()
    expect(page.url()).not.toContain('deleted=')
    await action.tap()
    await expect(page).toHaveURL(/deleted=/)
    await expect(page.getByTestId('transaction-detail-page')).toBeVisible()
  })
})

for (const width of [320, 375])
  test(`${width}: a write refused after its window was closed is told over the docked button`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 720 })
    await open(page, [row(1, { type: 'SENIOR_INCOME' })])
    let refuse = () => {}
    const held = new Promise<void>((done) => (refuse = done))
    await page.route(new RegExp(`${API_RE}/transactions/${idOf(1)}/validate$`), async (r) => {
      await held
      await jsonValid(r, apiErrorEnvelopeSchema, REFUSED, 400)
    })
    await page.getByTestId('finance-list-row').getByRole('button').first().click()
    await page.getByTestId('row-action-validate').click()
    const dialog = page.getByTestId('validate-transaction-dialog')
    await page.waitForTimeout(600)
    await dialog.getByTestId('validate-transaction-confirm').click()
    await page.waitForTimeout(600)
    await page.getByTestId('validate-confirm-ok').click()
    await dialog.getByTestId('dialog-close').click()
    await expect(dialog).toHaveCount(0)
    await expect(page.getByTestId('transaction-detail-page')).toHaveCount(0)
    refuse()
    const pill = page.getByTestId('row-failure-pill')
    await expect(pill).toBeVisible()
    await expect(pill).toContainText(/2\s150,00\sUSD/)
    await expect(page.getByTestId(`tx-row-write-failed-${idOf(1)}`)).toBeVisible()
    const create = page.getByTestId('finance-create-transaction-button')
    await page.waitForTimeout(600)
    const [message, button] = [await box(pill), await box(create)]
    expect(message.y + message.height).toBeLessThanOrEqual(button.y)
    expect(message.x + message.width).toBeLessThanOrEqual(width)
    // Several lines of text: a card, whose curve no line touches.
    await expect(pill).toHaveCSS('border-top-left-radius', '16px')
    // Home has no floating button either: the message is as wide there.
    // The tab bar has no link to it, and a load would forget the message.
    await page.evaluate(() => history.pushState({}, '', '/'))
    await expect(page.getByTestId('finance-create-transaction-button')).toHaveCount(0)
    await expect.poll(async () => (await box(pill)).width).toBe(message.width)
    await page.getByRole('link', { name: 'Фінанси' }).click()
    await expect(page.getByTestId('finance-list-row').first()).toBeVisible()
    // The button takes a press while the message is there.
    await create.click()
    await expect(page.getByTestId('create-transaction-dialog')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('create-transaction-dialog')).toHaveCount(0)
    await page.waitForTimeout(600)
    await pill.click()
    await expect(page.getByTestId('transaction-detail-page')).toBeVisible()
    await expect(pill).toHaveCount(0)
  })

/** The validation of the only row: from the menu of the table, or from the detail. */
async function openValidation(page: Page) {
  const menu = page.getByTestId(/^tx-row-menu-/)
  if (await menu.isVisible()) {
    await menu.click()
    return page.getByTestId(/^tx-row-validate-/).click()
  }
  await page.getByTestId('finance-list-row').getByRole('button').first().click()
  return page.getByTestId('row-action-validate').click()
}

/** The edit form of the only row: from the menu of the table, or from the detail. */
async function openEditForm(page: Page) {
  const menu = page.getByTestId(/^tx-row-menu-/)
  if (await menu.isVisible()) {
    await menu.click()
    return page.getByTestId(/^tx-row-admin-edit-/).click()
  }
  await page.getByTestId('finance-list-row').getByRole('button').first().click()
  const edit = page.getByTestId('row-action-edit')
  const more = page.getByTestId('row-action-more')
  await edit.or(more).first().waitFor()
  if (!(await edit.isVisible())) await more.click()
  return edit.click()
}

for (const width of [375, 768, 1440])
  test(`${width}: a refused edit of a paid row without a receipt is marked on the row`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 })
    await open(page, [row(1, { type: 'EXPENSE', status: 'PAID', receiverLabel: 'Hosting' })])
    await expect(page.getByText(/2\s150,00/).first()).toBeVisible()
    let refuse = () => {}
    const held = new Promise<void>((done) => (refuse = done))
    await page.route(new RegExp(`${API_RE}/transactions/${idOf(1)}/admin-edit$`), async (r) => {
      await held
      await jsonValid(r, apiErrorEnvelopeSchema, REFUSED, 400)
    })
    await openEditForm(page)
    await page.locator('#edit-notes').fill('Новий опис')
    await page.getByTestId('admin-edit-save').click()
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('admin-edit-save')).toHaveCount(0)
    refuse()
    await expect(page.getByTestId('edit-pill')).toBeVisible()
    await expect(page.getByTestId(`tx-edit-failed-${idOf(1)}`).first()).toBeVisible()
    if (width === 1440) return
    await expect(
      page.getByTestId('finance-list-row').getByRole('button', { name: /, Зміни не збережено$/ }),
    ).toBeVisible()
  })

for (const width of [375, 1440])
  test(`${width}: an action without an answer is told before the refused edit of its row`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 })
    await open(page, [row(1, { type: 'SENIOR_INCOME' })])
    await expect(page.getByText(/2\s150,00/).first()).toBeVisible()
    let refuse = () => {}
    const held = new Promise<void>((done) => (refuse = done))
    await page.route(new RegExp(`${API_RE}/transactions/${idOf(1)}/admin-edit$`), async (r) => {
      await held
      await jsonValid(r, apiErrorEnvelopeSchema, REFUSED, 400)
    })
    await page.route(new RegExp(`${API_RE}/transactions/${idOf(1)}/validate$`), (r) => r.abort())
    await openEditForm(page)
    await page.locator('#edit-notes').fill('Новий опис')
    await page.getByTestId('admin-edit-save').click()
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('admin-edit-save')).toHaveCount(0)
    refuse()
    const pill = page.getByTestId('edit-pill')
    await expect(pill).toContainText('Зміни не збережено')

    await openValidation(page)
    await page.waitForTimeout(600)
    await page.getByTestId('validate-transaction-confirm').click()
    await page.waitForTimeout(600)
    await page.getByTestId('validate-confirm-ok').click()
    await expect(page.getByTestId('validate-transaction-dialog')).toHaveCount(0)

    const unknown = page.getByTestId(`tx-row-write-unknown-${idOf(1)}`).first()
    const refused = page.getByTestId(`tx-edit-failed-${idOf(1)}`).first()
    await expect(unknown).toHaveText('Результат невідомий')
    await expect(refused).toHaveText('Зміни не збережено')
    const [above, below] = [await box(unknown), await box(refused)]
    expect(above.y + above.height).toBeLessThanOrEqual(below.y)
    await expect(pill).toHaveText(/^Результат невідомий.*Зміни не збереженоВідкрити$/)
    await page.evaluate(() => history.pushState({}, '', '/'))
    await expect(page.getByTestId('finance-create-transaction-button')).toHaveCount(0)
    await expect(pill).toHaveText(/^Результат невідомий.*Зміни не збереженоВідкрити$/)
    await page.waitForTimeout(600)
    await pill.click()
    await expect(page.getByTestId('row-write-unknown-banner')).toBeVisible()
  })

for (const width of [320, 375])
  test(`${width}: the heading of the drafts stands over the edge of the cards, as a day does`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 })
    await open(page, [row(1)])
    await page.route(new RegExp(`${API_RE}/transactions/expense$`), (r) =>
      jsonValid(r, apiErrorEnvelopeSchema, REFUSED, 400),
    )
    await page.getByTestId('finance-create-transaction-button').click()
    const sheet = page.getByTestId('create-transaction-dialog')
    await pickKind(sheet, 'expense')
    await sheet.getByTestId('amount-currency-amount-input').fill('70')
    await sheet.getByTestId('create-transaction-expense-category-input').fill('Хостинг')
    await sheet.getByTestId('receipt-input-mode-url').click()
    await sheet.getByTestId('receipt-input-url-field').fill('https://drive.example.com/r.pdf')
    await sheet.getByTestId('create-transaction-submit').click()
    const drafts = page.getByTestId('pinned-drafts')
    const [heading, card, day] = [
      await box(drafts.getByRole('heading')),
      await box(page.getByTestId('draft-row')),
      await box(page.locator('[data-slot=section-header] h2').last()),
    ]
    expect(heading.x).toBe(card.x)
    expect(heading.x).toBe(day.x)
  })

test.describe('by touch: the date of a settlement', () => {
  test.use({ hasTouch: true, isMobile: true })
  for (const width of [375, 768])
    test(`${width}: 44 px high, in the text size of the other fields`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 })
      await open(page, [row(1, { type: 'SENIOR_PENDING_PAYOUT', status: 'PENDING_PAYMENT' })])
      await page.getByTestId('finance-list-row').getByRole('button').first().tap()
      await page.getByTestId('row-action-settle').tap()
      const date = page.locator('#settle-senior-date')
      await expect.poll(async () => (await box(date)).height).toBe(44)
      await expect(date).toHaveCSS('font-size', '16px')
    })
})

test('375: an unknown payment can be checked, and the notice keeps its height', async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 900 })
  await open(page, [row(1, { type: 'SENIOR_INCOME' })])
  await page.route(new RegExp(`${API_RE}/transactions/${idOf(1)}/validate$`), (r) => r.abort())
  await page.getByTestId('finance-list-row').getByRole('button').first().click()
  await page.getByTestId('row-action-validate').click()
  await page.waitForTimeout(600)
  await page.getByTestId('validate-transaction-confirm').click()
  await page.waitForTimeout(600)
  await page.getByTestId('validate-confirm-ok').click()
  await expect(page.getByTestId('validate-transaction-dialog')).toHaveCount(0)
  await page.waitForTimeout(600)
  await page.getByTestId('finance-list-row').getByRole('button').first().click()
  const notice = page.getByTestId('row-write-unknown-banner')
  const text = page.getByTestId('row-write-unknown-banner-text')
  await expect(notice).toBeVisible()
  await expect(text).toHaveCount(1)
  await page.waitForTimeout(600)
  const before = await box(notice)
  await notice.getByRole('button', { name: 'Оновити' }).click()
  await expect(text).toContainText(/Поки невідомо\. Перевірено о \d\d:\d\d\./)
  expect(await box(notice)).toEqual(before)
  await page.route(new RegExp(`${API_RE}/transactions(/.*|\\?.*)?$`), (r) => r.abort())
  await notice.getByRole('button', { name: 'Оновити' }).click()
  await expect(text).toContainText('Не вдалося перевірити.', { timeout: 20_000 })
  expect(await box(notice)).toEqual(before)
})

for (const locale of ['uk', 'en'] as const)
  test(`320, ${locale}: both buttons of the filters are whole`, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 720 })
    await mockAuthAs(page, { ...USERS.admin, locale } as typeof USERS.admin)
    await page.route(new RegExp(`${API_RE}/transactions(\\?.*)?$`), (r) =>
      jsonValid(
        r,
        transactionSchema.array(),
        Array.from({ length: 842 }, (_, i) => row(i + 1)),
      ),
    )
    await page.goto('/finance?status=PENDING')
    await page.getByRole('button', { name: /^(Фільтри|Filters)/ }).click()
    const sheet = page.getByRole('dialog')
    const buttons = sheet.getByRole('button').filter({ hasText: /842|Скинути|Reset/ })
    await expect(buttons).toHaveCount(2)
    // The margin of the sheet is 16 px on both sides.
    const edges = await buttons.evaluateAll((all) =>
      all.map((el) => {
        const { left, right } = el.getBoundingClientRect()
        return left >= 16 && right <= 304 && el.scrollWidth <= el.clientWidth
      }),
    )
    expect(edges).toEqual([true, true])
  })

for (const [width, filter] of [
  [320, ''],
  [375, ''],
  [768, ''],
  [375, '?status=PENDING'],
  [768, '?status=PENDING'],
] as const)
  test(`${width}${filter}: the first day and its first row stand where the grey ones stood`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 })
    let answer = () => {}
    const held = new Promise<void>((done) => (answer = done))
    await open(page, [row(1), row(2)], held)
    if (filter) await page.goto(`/finance${filter}`)
    const list = page.getByTestId('finance-list')
    await expect(page.getByTestId('finance-list-skeleton-day')).toBeVisible()
    const day = await box(page.getByTestId('finance-list-skeleton-day'))
    const card = await box(list.locator('ul').first())
    answer()
    await expect(page.getByTestId('finance-list-row')).toHaveCount(2)
    expect(await box(list.locator('[data-slot=section-header]').first())).toEqual(day)
    const { height: _, ...place } = await box(list.locator('ul').first())
    expect(card).toMatchObject(place)
  })

for (const width of [375, 1440])
  test(`${width}: the plan of an expense takes its place before it is known`, async ({ page }) => {
    await page.setViewportSize({ width, height: 1000 })
    const expense = row(1, {
      type: 'EXPENSE',
      status: 'PAID',
      receiverId: null,
      receiverName: null,
    })
    await open(page, [expense])
    let answer = () => {}
    const held = new Promise<void>((done) => (answer = done))
    await page.route(
      new RegExp(`${API_RE}/transactions/[^/?]+/edit-preview(\\?.*)?$`),
      async (r) => {
        await held
        await r.fallback()
      },
    )
    if (width < 1024) await page.getByTestId('finance-list-row').getByRole('button').first().click()
    else await page.getByTestId(`tx-row-menu-${idOf(1)}`).click()
    await page
      .getByTestId(width < 1024 ? 'row-action-edit' : `tx-row-admin-edit-${idOf(1)}`)
      .click()
    await page.getByTestId('amount-currency-amount-input').fill('70')
    await expect(page.getByTestId('cascade-preview-loading')).toBeVisible()
    await page.waitForTimeout(600)
    const date = page.getByTestId('admin-edit-tx-date')
    const before = await box(date)
    answer()
    await expect(page.getByTestId('cascade-preview-empty')).toBeVisible()
    await page.waitForTimeout(400)
    expect(await box(date)).toEqual(before)
  })

for (const locale of ['uk', 'en'] as const)
  test(`1440, ${locale}: beside the docked form the hint of the search is whole, filtered too`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await mockAuthAs(page, { ...USERS.admin, locale } as typeof USERS.admin)
    for (const filters of ['', '?type=SENIOR_PENDING_PAYOUT&status=PENDING_CASH_CONFIRM']) {
      await page.goto(`/finance${filters}`)
      await page.getByTestId('finance-create-transaction-button').click()
      await expect(page.getByTestId('create-transaction-dialog')).toBeVisible()
      const room = await page
        .getByTestId('finance-toolbar')
        .getByRole('searchbox')
        .evaluate((el) => {
          const input = el as HTMLInputElement
          const style = getComputedStyle(input)
          const pen = document.createElement('canvas').getContext('2d')!
          pen.font = style.font
          const text = pen.measureText(input.placeholder).width
          const inside =
            input.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
          return text > 0 ? inside - text : -1
        })
      expect(room, filters).toBeGreaterThanOrEqual(0)
    }
  })

for (const locale of ['uk', 'en'] as const)
  test(`1440, ${locale}: beside the docked detail the search gives its room before a filter loses a letter`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    const user = { ...USERS.admin, locale } as typeof USERS.admin
    await open(page, [row(1, { type: 'SENIOR_INCOME' })], undefined, false, user)
    await page.addStyleTag({ content: '::-webkit-scrollbar { width: 15px }' })
    await page.locator('tr[data-tx-id]').first().click()
    await expect(page.getByTestId('finance-preset-queue')).toBeVisible()
    await page.waitForTimeout(600)
    const cut = await page
      .getByTestId('finance-toolbar')
      .getByRole('combobox')
      .evaluateAll((all) =>
        all.map((el) => {
          const label = el.querySelector('span')!
          return [label.textContent, label.scrollWidth - label.clientWidth]
        }),
      )
    expect(cut).toHaveLength(2)
    expect(cut).toEqual(cut.map(([text]) => [text, 0]))
  })

for (const width of [320, 375, 1440])
  test(`${width}: the reason of an old day comes under the day and moves nothing above it`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 })
    await open(page, [])
    await page.getByTestId('finance-create-transaction-button').click()
    const day = page.getByTestId('create-transaction-date')
    await day.scrollIntoViewIfNeeded()
    await day.click()
    // Two months back is past the window on every day of the year.
    for (let i = 0; i < 2; i++)
      await page.getByRole('button', { name: 'Попередній місяць' }).click()
    const before = await box(day)
    await page.locator('[role="gridcell"]:not([data-outside="true"]) button').first().click()
    const reason = page.getByLabel('Причина давньої дати')
    await expect(reason).toBeVisible()
    await expect(page.getByRole('grid')).toHaveCount(0)
    const [above, field] = [await box(day), await box(reason)]
    expect(above.y).toBe(before.y)
    expect(field.y).toBeGreaterThanOrEqual(above.y + above.height)
    expect(field.height).toBeGreaterThanOrEqual(width < 1024 ? 44 : 36)
    expect(field.x).toBeGreaterThanOrEqual(16)
    expect(field.x + field.width).toBeLessThanOrEqual(width - 16)

    await page.getByTestId('create-transaction-submit').click()
    await expect(reason).toHaveAttribute('aria-invalid', 'true')
    await expect(reason).toHaveAccessibleDescription('Вкажіть, чому дата така давня')
  })

/** Answers a write late: the returned call sends the refusal. */
async function refuseLate(page: Page, path: string) {
  let refuse = () => {}
  const held = new Promise<void>((done) => (refuse = done))
  await page.route(new RegExp(`${API_RE}/transactions/${idOf(1)}/${path}$`), async (r) => {
    await held
    await jsonValid(r, apiErrorEnvelopeSchema, REFUSED, 400)
  })
  return () => refuse()
}
const shot = (page: Page, name: string) =>
  page.screenshot({ path: test.info().outputPath(`${name}.png`) })
const overlap = (
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number },
) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height

for (const width of [320, 375, 768, 1000])
  test(`${width}: two marks on a row leave its long amount whole`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    await open(page, [
      row(1, { type: 'SENIOR_INCOME', amount: '12345678.90', receiverName: 'Олена' }),
      row(2),
    ])
    const first = page.getByTestId('finance-list-row').first()
    const amount = first.getByText(/12\s345\s678,90/).last()
    await expect(amount).toBeVisible()
    const still = (await box(page.getByTestId('finance-list-row').nth(1))).height
    const refuse = await refuseLate(page, 'validate')
    const menu = page.getByTestId(`tx-row-menu-${idOf(1)}`)
    const inMenu = await menu.isVisible()
    await (inMenu ? menu : first.getByRole('button').first()).click()
    await page.getByTestId(inMenu ? `tx-row-validate-${idOf(1)}` : 'row-action-validate').click()
    const dialog = page.getByTestId('validate-transaction-dialog')
    await page.waitForTimeout(600)
    await dialog.getByTestId('validate-transaction-confirm').click()
    await page.waitForTimeout(600)
    await page.getByTestId('validate-confirm-ok').click()
    await dialog.getByTestId('dialog-close').click()
    await expect(dialog).toHaveCount(0)
    refuse()
    const state = first.getByTestId(/^tx-status-badge-/)
    const mark = first.getByTestId(`tx-row-write-failed-${idOf(1)}`)
    await expect(mark).toBeVisible()
    await page.waitForTimeout(400)
    await shot(page, `marks-${width}`)
    const [a, s, m, card] = [await box(amount), await box(state), await box(mark), await box(first)]
    expect(overlap(a, s)).toBe(false)
    expect(overlap(a, m)).toBe(false)
    expect(overlap(s, m)).toBe(false)
    expect(m.y + m.height).toBeLessThanOrEqual(card.y + card.height)
    // A row without a second mark keeps its height.
    expect((await box(page.getByTestId('finance-list-row').nth(1))).height).toBe(still)
  })

/**
 * The buttons of the page and its panels that a message in the corner lies on. A row is no button,
 * nor are the tiles that lie hidden under it until a swipe.
 */
const covered = (page: Page, message: string) =>
  page.evaluate((id) => {
    const m = document.querySelector(`[data-testid="${id}"]`)!.getBoundingClientRect()
    return [...document.querySelectorAll('button, a[href], input')]
      .filter(
        (el) =>
          !el.closest(
            '[data-testid="floating-stack"], [data-slot="list-row"], [data-testid^="swipe-tile-"]',
          ),
      )
      .filter((el) => {
        const r = el.getBoundingClientRect()
        const [left, right] = [Math.max(r.left, m.left), Math.min(r.right, m.right)]
        const [top, bottom] = [Math.max(r.top, m.top), Math.min(r.bottom, m.bottom)]
        if (left >= right || top >= bottom) return false
        // A page of its own, or a sheet that dims the page, lies over the message.
        const seen = document.elementFromPoint((left + right) / 2, (top + bottom) / 2)
        return !!seen?.closest('[data-testid="floating-stack"]')
      })
      .map((el) => el.getAttribute('data-testid') ?? el.textContent)
  }, message)

for (const width of [640, 768, 1000, 1024, 1440, 1920])
  test(`${width}: a message that stays lies on no action of a row or of a panel`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 })
    await open(
      page,
      Array.from({ length: 60 }, (_, i) => row(i + 1, { amount: '123.45' })),
    )
    const refuse = await refuseLate(page, 'admin-edit')
    const rows = page.getByTestId('finance-list-row')
    const menu = page.getByTestId(`tx-row-menu-${idOf(1)}`)
    await menu.or(rows.first()).first().waitFor()
    // Beside its detail the list has no menus.
    const hasMenus = await menu.isVisible()
    await (hasMenus ? menu : rows.first().getByRole('button').first()).click()
    const edit = page.getByTestId(hasMenus ? `tx-row-admin-edit-${idOf(1)}` : 'row-action-edit')
    await edit.or(page.getByTestId('row-action-more')).first().waitFor()
    if (!(await edit.isVisible())) await page.getByTestId('row-action-more').click()
    await edit.click()
    await page.locator('#edit-notes').fill('Новий опис')
    await page.getByTestId('admin-edit-save').click()
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('admin-edit-save')).toHaveCount(0)
    refuse()
    const pill = page.getByTestId('edit-pill')
    await expect(pill).toContainText('Зміни не збережено')
    await expect(pill).toBeInViewport({ ratio: 1 })
    // On the edge of the list.
    const edge = hasMenus && width >= 1024 ? page.getByRole('table') : page.getByRole('searchbox')
    expect(Math.abs((await box(pill)).x - (await box(edge)).x)).toBeLessThanOrEqual(1)
    await shot(page, `message-${width}`)
    expect(await covered(page, 'edit-pill')).toEqual([])

    // The end of the list comes out from under it.
    const last = hasMenus ? page.getByTestId(/^tx-row-menu-/).last() : rows.last()
    // The list by touch grows while it is scrolled.
    await expect(async () => {
      await last.evaluate((el) => {
        for (let up = el.parentElement; up; up = up.parentElement) up.scrollTop = up.scrollHeight
      })
      const [message, end] = [await box(pill), await box(last)]
      expect(end.y + end.height).toBeLessThanOrEqual(message.y)
    }).toPass({ timeout: 10_000 })
    await shot(page, `message-end-${width}`)

    // The panel of a row: its buttons stand in the bottom corner.
    if (hasMenus) {
      await page
        .getByTestId(/^tx-row-menu-/)
        .last()
        .click()
      await page.getByTestId(/^tx-row-open-/).click()
    } else await last.getByRole('button').first().click()
    const pay = page.getByTestId('row-action-salary')
    await expect(pay).toBeInViewport({ ratio: 1 })
    await page.waitForTimeout(400)
    await shot(page, `message-panel-${width}`)
    expect(await covered(page, 'edit-pill')).toEqual([])
  })

for (const width of [640, 768])
  test(`${width}: the filters stand whole under the search`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    await open(page, [row(1), row(2)])
    const search = page.getByTestId('finance-list-search')
    await expect(page.getByTestId('finance-list-row')).toHaveCount(2)
    await shot(page, `filters-${width}`)
    const filters = await search.evaluate(
      (el) => el.nextElementSibling!.getBoundingClientRect().top,
    )
    const field = await box(search)
    expect(filters).toBeGreaterThanOrEqual(field.y + field.height)
  })

for (const width of [320, 375, 640])
  test(`${width}: the buttons of the header end over the edge of the search and the cards`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 720 })
    await open(page, [row(1), row(2)])
    await expect(page.getByTestId('finance-list-row')).toHaveCount(2)
    await shot(page, `header-${width}`)
    const right = async (l: Locator) => {
      const b = await box(l)
      return Math.round(b.x + b.width)
    }
    const search = await right(page.getByRole('searchbox'))
    const cards = await page
      .getByTestId('finance-list-row')
      .first()
      .evaluate((el) => Math.round(el.closest('ul')!.getBoundingClientRect().right))
    expect(cards).toBe(search)
    const header = page.getByTestId('finance-page').getByRole('button', {
      // On a phone the create button is not in the header.
      name:
        width < 640
          ? /^(Перевірити хеш|Пропущені зарплати)/
          : /^(Перевірити хеш|Пропущені зарплати|Нова транзакція)/,
    })
    const ends = await header.evaluateAll((all) =>
      all.map((el) => Math.round(el.getBoundingClientRect().right)),
    )
    expect(Math.max(...ends)).toBe(search)
  })

test.describe('by touch: what a window keeps its place for', () => {
  test.use({ hasTouch: true, isMobile: true })
  for (const width of [320, 375, 768])
    test(`${width}: «Сьогодні» is 44 px high, inside the calendar, and the calendar does not change with it`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 900 })
      await open(page, [])
      await page.getByTestId('finance-create-transaction-button').tap()
      const day = page.getByTestId('create-transaction-date')
      await day.tap()
      const calendar = page
        .getByRole('dialog')
        .filter({ has: page.getByRole('grid') })
        .last()
      const today = calendar.getByRole('button', { name: 'Сьогодні', exact: true })
      await expect.poll(async () => (await box(today)).height).toBe(44)
      const [outer, inner] = [await box(calendar), await box(today)]
      expect(inner.x).toBeGreaterThanOrEqual(outer.x)
      expect(inner.x + inner.width).toBeLessThanOrEqual(outer.x + outer.width)
      expect(inner.y + inner.height).toBeLessThanOrEqual(outer.y + outer.height)
      const grid = await box(page.getByRole('grid'))
      expect(inner.y).toBeGreaterThanOrEqual(grid.y + grid.height)
      await shot(page, `today-${width}`)
      await today.evaluate((el: HTMLButtonElement) => (el.disabled = true))
      expect((await box(calendar)).height).toBe(outer.height)
      await today.evaluate((el: HTMLButtonElement) => (el.disabled = false))
      await today.tap()
      await expect(page.getByRole('grid')).toHaveCount(0)
    })
})

for (const width of [375, 1440])
  test(`${width}: a typed hash moves nothing in the confirmation of a payout`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    await open(page, [row(1, { type: 'PAYOUT', status: 'PENDING_PAYMENT' })])
    if (width < 640) {
      await page.getByTestId('finance-list-row').getByRole('button').first().click()
      await page.getByTestId('row-action-confirm').click()
    } else {
      await page.getByTestId(/^tx-row-menu-/).click()
      await page.getByTestId(/^confirm-payout-button-/).click()
    }
    const hash = page.getByTestId('confirm-payout-tx-hash')
    const submit = page.getByTestId('confirm-payout-submit')
    await expect(hash).toBeVisible()
    // The window has come to rest.
    await page.waitForTimeout(600)
    const link = page.getByRole('link', { name: 'Відкрити в Etherscan' })
    await expect(link).toHaveCount(0)
    await shot(page, `hash-before-${width}`)
    const before = [await box(hash), await box(submit)]
    await hash.fill(`0x${'a'.repeat(64)}`)
    await expect(link).toBeVisible()
    expect([await box(hash), await box(submit)]).toEqual(before)
    await shot(page, `hash-after-${width}`)
  })

// A scrollbar that takes room, as on Linux and Windows, and letters about 8 % wider than ours.
const OTHER_SYSTEM =
  '::-webkit-scrollbar { width: 15px } * { letter-spacing: 0.04em !important; transition: none !important }'
const LARGE_TEXT = `${OTHER_SYSTEM} html { font-size: 200% }`
for (const locale of ['uk', 'en'] as const)
  for (const [width, name, css] of [
    [640, 'wider letters', OTHER_SYSTEM],
    [700, 'wider letters', OTHER_SYSTEM],
    [768, 'wider letters', OTHER_SYSTEM],
    [1024, 'wider letters', OTHER_SYSTEM],
    [1440, 'wider letters', OTHER_SYSTEM],
    [640, 'text of 200 %', LARGE_TEXT],
  ] as const)
    test(`${width}, ${locale}, ${name}: the buttons of the header and the filters stay over the list`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 720 })
      await open(page, [row(1), row(2)], undefined, false, {
        ...USERS.admin,
        locale,
      } as typeof USERS.admin)
      await expect(page.getByText('Розробник 1').first()).toBeVisible()
      await expect(page.getByTestId('finance-create-transaction-button')).toContainText(
        locale === 'uk' ? 'Нова транзакція' : 'New transaction',
      )
      await page.addStyleTag({ content: css })
      await shot(page, `system-${width}-${locale}-${css === LARGE_TEXT ? 'large' : 'wide'}`)
      const places = await page.getByTestId('finance-page').evaluate((root) => {
        const list = root.querySelector(':scope > .flex-1 .overflow-y-auto')!
        const { left, width: outer } = list.getBoundingClientRect()
        // On the desktop the list has the margin itself, by touch its cards have 1 rem.
        const rem = parseFloat(getComputedStyle(document.documentElement).fontSize)
        const margin = parseFloat(getComputedStyle(list).paddingRight) || rem
        const buttons = ['salary-gap', 'check-hash', 'create-transaction'].map((id) =>
          root.querySelector(`[data-testid="finance-${id}-button"]`)!.getBoundingClientRect(),
        )
        // The rows by touch are a column that may end before the page does, in a card with a border of 1 px.
        const row = list.querySelector('li[data-tx-id]')
        const end = row ? row.getBoundingClientRect().right + 1 : left + list.clientWidth - margin
        return {
          scrollbar: outer - list.clientWidth,
          startsInside: Math.min(...buttons.map((b) => b.left)) >= left + margin,
          lines: new Set(buttons.map((b) => Math.round(b.top))).size,
          pastTheEnd: Math.round(Math.max(...buttons.map((b) => b.right)) - end),
          outside: [...root.querySelectorAll('button')]
            .filter((b) => b.getBoundingClientRect().right > end + 1)
            .map((b) => b.textContent),
        }
      })
      expect(places).toEqual({
        scrollbar: 15,
        startsInside: true,
        // Text of 200 % may take a line for each button.
        lines: css === LARGE_TEXT ? 3 : 1,
        pastTheEnd: 0,
        outside: [],
      })
    })

for (const width of [1024, 1440])
  test(`${width}: a date of an earlier year stands on one line, in letters 8 % wider too`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 })
    await open(page, [row(1, { txDate: '2025-11-28T00:00:00.000Z' }), row(2)])
    const cells = page.locator('tr[data-tx-id] td:first-child')
    await expect(cells).toHaveCount(2)
    await page.addStyleTag({ content: OTHER_SYSTEM })
    // The rows take the wider letters a moment later.
    await page.waitForTimeout(400)
    await expect(cells.filter({ hasText: '2025' })).toHaveText('28.11.2025')
    const dates = await cells.evaluateAll((all) =>
      all.map((cell) => {
        const range = document.createRange()
        range.selectNodeContents(cell)
        const rects = [...range.getClientRects()]
        return {
          lines: new Set(rects.map((r) => Math.round(r.top))).size,
          isInside: range.getBoundingClientRect().right <= cell.getBoundingClientRect().right,
        }
      }),
    )
    expect(dates).toEqual(Array(2).fill({ lines: 1, isInside: true }))
  })

test.describe('a low phone', () => {
  test.use({ hasTouch: true, isMobile: true })
  for (const width of [320, 375])
    for (const form of ['create', 'edit'] as const)
      test(`${width} by 700, the ${form} form: «Сьогодні» is seen without a scroll and picks today`, async ({
        page,
      }) => {
        await page.setViewportSize({ width, height: 700 })
        await open(page, [row(1)])
        if (form === 'create') await page.getByTestId('finance-create-transaction-button').tap()
        else await openEditForm(page)
        const day = page.getByTestId(
          form === 'create' ? 'create-transaction-date' : 'admin-edit-tx-date',
        )
        await day.tap()
        const calendar = page
          .getByRole('dialog')
          .filter({ has: page.getByRole('grid') })
          .last()
        const today = calendar.getByRole('button', { name: 'Сьогодні', exact: true })
        await expect(today).toBeInViewport({ ratio: 1 })
        // The popup has stopped growing.
        await expect.poll(async () => (await box(today)).height).toBe(44)
        const [outer, inner] = [await box(calendar), await box(today)]
        expect(inner.y + inner.height).toBeLessThanOrEqual(outer.y + outer.height)
        await shot(page, `low-${form}-${width}`)
        // The last week can still be reached above it.
        const last = page.getByRole('grid').getByRole('button').last()
        await last.scrollIntoViewIfNeeded()
        await last.focus()
        const lastDay = await box(last)
        expect(lastDay.y + lastDay.height).toBeLessThanOrEqual((await box(today)).y)
        await today.tap()
        await expect(page.getByRole('grid')).toHaveCount(0)
      })
})

const FIGURES = {
  balance: 1234.5,
  dropSharePercent: 5,
  pendingIncomesCount: 2,
  debtToCompany: 0,
  pendingObligationAmount: 31,
  pendingObligationCount: 2,
}
for (const isTouch of [true, false])
  test.describe(`the page of a DROP, ${isTouch ? 'by touch' : 'with a mouse'}`, () => {
    test.use({ hasTouch: isTouch, isMobile: isTouch })
    for (const width of isTouch ? [320, 375, 640, 768] : [1024, 1440])
      test(`${width}: one left edge, and nothing moves when the balance comes`, async ({
        page,
      }) => {
        await page.setViewportSize({ width, height: 900 })
        await mockRolePages(page, 'DROP')
        await page.route(new RegExp(`${API_RE}/finance/drop/me/incomes(\\?.*)?$`), (r) =>
          jsonValid(r, paginatedDropIncomesSchema, { items: [], total: 0, page: 1, limit: 20 }),
        )
        let answer = () => {}
        const answered = new Promise<void>((done) => (answer = done))
        await page.route(new RegExp(`${API_RE}/finance/drop/me/summary$`), async (r) => {
          await answered
          await jsonValid(r, dropSelfSummarySchema, FIGURES)
        })
        await page.goto('/finance')
        const list = page.getByTestId('drop-incomes-table')
        await expect(list.getByText('Доходів ще немає')).toBeVisible()
        const grey = await box(
          page.getByTestId('drop-finance-scroll').locator('> div > div:visible').nth(1),
        )
        const below = (await box(list)).y
        await shot(page, `drop-grey-${width}`)
        answer()
        const card = page.getByTestId('drop-balance-card')
        await expect(card).toBeVisible()
        await shot(page, `drop-${width}`)
        expect.soft(await box(card)).toEqual(grey)
        expect.soft((await box(list)).y).toBe(below)

        const left = async (l: Locator) => Math.round((await box(l)).x)
        const edge = await left(card)
        expect.soft(await left(page.getByTestId('drop-register-income-btn'))).toBe(edge)
        // The lists take the full width by touch; what they hold stands on the edge.
        const words = async (text: string) =>
          page.getByText(text, { exact: true }).evaluate((el) => {
            const range = document.createRange()
            range.selectNodeContents(el)
            return Math.round(range.getBoundingClientRect().left)
          })
        const starts = isTouch
          ? [await words('МОЇ ДОХОДИ'), await words('Переказів ще не було')]
          : [await left(list)]
        expect.soft(starts).toEqual(starts.map(() => edge))

        // The three figures: one line, each in the middle of its column with its name under it.
        const figures = await Promise.all(
          ['share-percent', 'pending-count', 'debt'].map((id) =>
            page.getByTestId(`drop-balance-${id}`).evaluate((el) => {
              const name = el.parentElement!.nextElementSibling!
              const range = document.createRange()
              range.selectNodeContents(name)
              const [text, column] = [range, name.parentElement!].map((x) =>
                x.getBoundingClientRect(),
              )
              return {
                top: Math.round(el.getBoundingClientRect().top),
                isCentred: Math.abs(text!.left + text!.right - column!.left - column!.right) < 2,
              }
            }),
          ),
        )
        expect(figures).toEqual(Array(3).fill({ top: figures[0]!.top, isCentred: true }))
      })
  })
