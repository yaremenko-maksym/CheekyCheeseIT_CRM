/**
 * finance-detail.spec.ts: the places and sizes of the detail that no unit test can see. The amount and
 * the status stay on one line, touch targets are 44 px, nothing moves when the data arrives, and Back
 * returns to the same place of the list. Mocked: only the layout and the address are asked.
 */
import { test, expect, API_RE, USERS, mockAuthAs } from '../../fixtures'
import type { Locator, Page } from '@playwright/test'
import { jsonValid } from '../../fixtures/route-helpers'
import { transactionSchema } from '../../../../../packages/shared/src/schemas/finance/transaction'

const at = (i: number) => new Date(Date.UTC(2026, 10, 28 - Math.floor(i / 3))).toISOString()
const idOf = (i: number) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`

function row(i: number, over: object = {}) {
  return {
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
    projectName: 'Альфа',
    receiptDocumentId: null,
    receiptExternalUrl: null,
    seniorSharePercent: null,
    createdBy: USERS.admin.id,
    txFromAddress: null,
    notes: null,
    salaryMonth: '2026-11',
    txHash: null,
    rejectionReason: null,
    payoutRequestId: null,
    validatedBy: null,
    validatedAt: null,
    txDate: at(i),
    createdAt: at(i),
    updatedAt: at(i),
    ...over,
  }
}

async function open(
  page: Page,
  rows: ReturnType<typeof row>[],
  path = '/finance',
  locale: 'uk' | 'en' = 'uk',
) {
  // `MockUser` has the literal locale of its first entry; the app takes both.
  await mockAuthAs(page, { ...USERS.admin, locale } as typeof USERS.admin)
  await page.route(new RegExp(`${API_RE}/transactions(\\?.*)?$`), (r) =>
    jsonValid(r, transactionSchema.array(), rows),
  )
  await page.route(new RegExp(`${API_RE}/transactions/[0-9a-f-]{36}$`), (r) =>
    jsonValid(
      r,
      transactionSchema,
      rows.find((x) => r.request().url().endsWith(x.id)),
    ),
  )
  await page.goto(path)
}

/** Measured in the font of the page: a line in the stand-in one has another height. */
const box = async (l: Locator) => {
  await l.page().evaluate(() => document.fonts.ready.then(() => undefined))
  return (await l.boundingBox())!
}
/** The row that opens the detail: a list row on phone and tablet, a table row on desktop. */
const opener = (page: Page, width: number) =>
  width < 1024
    ? page.getByTestId('finance-list-row').getByRole('button').first()
    : page.getByTestId(`tx-row-${idOf(1)}`)
const detailOf = (page: Page) =>
  page.getByTestId(/^(transaction-detail-page|transaction-detail-pane)$/)

/** The container has finished sliding in: only then its places mean anything. */
const arrived = (detail: Locator) =>
  detail.evaluate((el) => {
    const moving = el.closest('[role="dialog"]') ?? el
    return Promise.all(moving.getAnimations().map((a) => a.finished)).then(() => undefined)
  })

/** On how many lines the text of an element stands. */
const lines = (l: Locator) =>
  l.evaluate((el) => {
    const range = document.createRange()
    range.selectNodeContents(el)
    return new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size
  })

const LONG = {
  type: 'ADMIN_INCOME',
  status: 'PENDING_CASH_CONFIRM',
  amount: '1234567.00',
  currency: 'EUR',
  salaryMonth: null,
  receiverName: 'Олександра-Вікторія Перехрестенко-Заболотна',
}

for (const width of [320, 375, 768, 1000, 1024, 1440, 1920]) {
  test(`${width}: the amount and the status take one line each, nothing runs out`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 })
    await open(page, [row(1, LONG)])
    await opener(page, width).click()
    const detail = detailOf(page)
    const amount = detail.getByTestId('detail-amount')
    const status = detail.getByTestId('detail-status')
    await expect(amount).toHaveText(/^≈ .+USD$/)
    expect(await lines(amount)).toBe(1)
    expect(await lines(status)).toBe(1)
    const card = detail.getByTestId('detail-facts')
    await arrived(detail)
    for (const el of [amount, status]) {
      const [b, c] = [await box(el), await box(card)]
      expect(b.x).toBeGreaterThanOrEqual(c.x - 1)
      expect(b.x + b.width).toBeLessThanOrEqual(c.x + c.width + 1)
    }
    expect(await detail.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  })
}

test.describe('touch', () => {
  test.use({ hasTouch: true, isMobile: true })
  for (const width of [320, 375, 768, 1000, 1180]) {
    test(`${width}: every target of the detail is 44 px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 })
      await open(page, [row(1)])
      await opener(page, width).tap()
      const detail = detailOf(page)
      await expect(detail.getByRole('link')).toHaveCount(2)
      const targets = await detail.locator('a, button').all()
      expect(targets.length).toBeGreaterThanOrEqual(7)
      for (const target of targets) {
        await expect.poll(async () => (await box(target)).height).toBeGreaterThanOrEqual(44)
        // A fraction of a pixel is the layout's rounding.
        expect(Math.round((await box(target)).width)).toBeGreaterThanOrEqual(44)
      }
      await detail.getByTestId('row-action-more').tap()
      const item = page.getByRole('menuitem')
      await expect.poll(async () => (await box(item)).height).toBeGreaterThanOrEqual(44)
    })
  }
})

for (const [width, x] of [
  [375, 0],
  [768, 80],
] as const) {
  test(`${width}: a screen of its own; Back and the arrow return to the same place`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 812 })
    await open(
      page,
      Array.from({ length: 40 }, (_, i) => row(i + 1)),
    )
    const target = page.getByTestId('finance-list-row').nth(24)
    await target.scrollIntoViewIfNeeded()
    const first = (await box(target)).y
    const detail = page.getByTestId('transaction-detail-page')
    const leaves = [() => page.goBack(), () => detail.getByTestId('back-button').click()]
    for (const [i, leave] of leaves.entries()) {
      await target.getByRole('button').first().click()
      await expect(detail).toBeVisible()
      await expect(page).toHaveURL(new RegExp(`tx=${idOf(25)}`))
      await expect.poll(async () => (await box(detail)).x).toBe(x)
      expect((await box(detail)).width).toBe(width - x)
      // No tab bar stands under this screen, so it reaches the lower edge.
      expect((await box(detail)).y + (await box(detail)).height).toBe(812)
      // The second click may scroll the list itself, so each way out is held to its own start.
      const { y } = await box(target)
      expect(i === 0 ? y : first).toBe(first)
      await leave()
      await expect(detail).toHaveCount(0)
      await expect(page).toHaveURL(/\/finance$/)
      expect((await box(target)).y).toBe(y)
    }
  })
}

for (const width of [375, 1440]) {
  test(`${width}: an address of a transaction opens it, and closing leaves the list`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 })
    await open(page, [row(1), row(2)], `/finance?tx=${idOf(2)}`)
    const detail = detailOf(page)
    await expect(detail.getByTestId('detail-head')).toContainText('Розробник 2')
    await detail.getByTestId(width < 1024 ? 'back-button' : 'transaction-detail-pane-close').click()
    await expect(detail).toHaveCount(0)
    await expect(page).toHaveURL(/\/finance$/)
  })
}

for (const width of [320, 375])
  for (const { locale, share, shareText } of [
    { locale: 'uk', share: 'Частка сеньйора', shareText: '26% за замовчуванням' },
    { locale: 'en', share: 'Senior’s share', shareText: '26% by default' },
  ] as const)
    test(`${width}, ${locale}: the amounts of a payout arrive without moving a row, whole`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 1200 })
      const payout = row(1, {
        type: 'PAYOUT',
        status: 'PENDING_PAYMENT',
        amount: '1234567.89',
        currency: 'USDT',
        senderId: USERS.senior.id,
        senderName: 'Олег Демо',
        senderLabel: null,
        receiverId: null,
        receiverName: null,
        payoutRequestId: idOf(9),
        salaryMonth: null,
      })
      await open(page, [payout], '/finance', locale)
      let answer = () => {}
      const held = new Promise<void>((done) => (answer = done))
      const payoutRequest = {
        seniorId: USERS.senior.id,
        incomeAmount: '1234567.89',
        payableAmount: '1234567.89',
        seniorSharePercent: 26,
        seniorSharePercentSource: 'USER_DEFAULT',
      }
      await page.route(new RegExp(`${API_RE}/transactions/${idOf(1)}$`), async (r) => {
        await held
        await jsonValid(r, transactionSchema, { ...payout, payoutRequest })
      })
      await opener(page, width).click()
      const facts = page.getByTestId('detail-fact')
      const places = () =>
        facts.evaluateAll((els) => els.map((el) => el.getBoundingClientRect().top))
      await expect(facts.last()).toContainText(share)
      const detail = page.getByTestId('transaction-detail-page')
      await expect.poll(async () => (await box(detail)).x).toBe(0)
      const before = await places()
      answer()
      await expect(facts.last()).toContainText(shareText)
      expect(await places()).toEqual(before)
      const values = detail.getByTestId('detail-fact-value')
      const figures = values.filter({ hasText: /1.234.567.89.USDT/ })
      await expect(figures).toHaveCount(2)
      for (const value of [
        await figures.all(),
        await facts.last().getByTestId('detail-fact-value').all(),
      ].flat())
        expect(await lines(value), (await value.textContent()) ?? '').toBe(1)
      expect(await detail.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    })

for (const width of [640, 768, 834, 899])
  test(`${width}: the detail and its bars fill the screen beside the rail, the text stands in the middle`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 })
    await open(page, [row(1)])
    await opener(page, width).click()
    const detail = page.getByTestId('transaction-detail-page')
    await arrived(detail)
    const inner = await detail.evaluate((el) => el.clientWidth)
    for (const bar of ['detail-column', 'detail-header', 'detail-footer']) {
      const b = await box(detail.getByTestId(bar))
      expect([bar, b.x, b.width]).toEqual([bar, 80, inner])
    }
    const card = await box(detail.getByTestId('detail-facts'))
    const button = await box(detail.getByTestId('row-action-buttons'))
    expect(Math.abs(card.x - 80 - (80 + inner - card.x - card.width))).toBeLessThanOrEqual(1)
    expect([button.x, button.width]).toEqual([card.x, card.width])
  })

for (const width of [320, 375, 768])
  test(`${width}: the ID breaks after a hyphen only, into lines of like length`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 })
    const id = 'd8f0b7aa-93c4-4e6d-8b52-0a4c6e8f1b3d'
    await open(page, [row(1, { id })])
    await opener(page, width).click()
    const text = page.getByTestId('detail-id')
    await expect(text).toHaveText(`ID: ${id}`)
    const parts = await text.locator('span').evaluateAll((spans) =>
      spans.map((el) => {
        const rects = [...el.getClientRects()]
        return { lines: rects.length, top: Math.round(rects[0]!.top), text: el.textContent ?? '' }
      }),
    )
    expect(parts.map((part) => part.lines)).toEqual([1, 1, 1, 1, 1])
    const tops = [...new Set(parts.map((part) => part.top))]
    expect(tops.length).toBeLessThanOrEqual(2)
    const letters = tops.map((top) =>
      parts.filter((part) => part.top === top).reduce((n, part) => n + part.text.length, 0),
    )
    // One line holds all 36 signs; of two, the shorter one holds 12 at least.
    expect(Math.min(...letters)).toBeGreaterThanOrEqual(12)
  })

test('375: Back and Forward of the browser close and open the detail, the filters stay', async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 812 })
  await open(page, [row(1), row(2)], '/finance?type=SALARY&month=2026-11')
  await opener(page, 375).click()
  const detail = page.getByTestId('transaction-detail-page')
  await expect(detail).toBeVisible()
  const filters = /type=SALARY&month=2026-11/
  for (let i = 0; i < 2; i++) {
    await page.goBack()
    await expect(detail).toHaveCount(0)
    await expect(page).toHaveURL(filters)
    expect(page.url()).not.toContain('tx=')
    await page.goForward()
    await expect(detail.getByTestId('detail-head')).toBeVisible()
    await expect(page).toHaveURL(filters)
    expect(page.url()).toContain(`tx=${idOf(1)}`)
  }
  await detail.getByTestId('back-button').click()
  await expect(detail).toHaveCount(0)
  await expect(page).toHaveURL(filters)
  expect(page.url()).not.toContain('tx=')
})

for (const width of [375, 768, 1440])
  test(`${width}: an address of a transaction that cannot be opened says so over the list`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 })
    await open(page, [row(1), row(2)], `/finance?type=SALARY&tx=${idOf(77)}`)
    const notice = page.getByTestId('finance-detail-missing')
    await expect(notice).toBeVisible()
    await expect(detailOf(page)).toHaveCount(0)
    await expect(opener(page, width)).toBeVisible()
    await expect(page).toHaveURL(/\/finance\?type=SALARY$/)
    await notice.getByRole('button').click()
    await expect(notice).toHaveCount(0)
    await opener(page, width).click()
    await expect(detailOf(page)).toBeVisible()
  })

test('1440: Esc closes a detail that was opened by an address', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await open(page, [row(1), row(2)], `/finance?tx=${idOf(1)}`)
  const panel = page.getByTestId('finance-detail-docked')
  await expect(panel).toBeVisible()
  await expect(panel).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(panel).toHaveCount(0)
  await expect(page).not.toHaveURL(/tx=/)
})
