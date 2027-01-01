/**
 * finance-edges.spec.ts: edges and places of the finance page for a long list, another role and another
 * language, and where a refused payment of a payout is told. Mocked: only the page is asked.
 */
import { test, expect, API_RE, USERS, PROJECTS, mockAuthAs } from '../../fixtures'
import type { Locator, Page } from '@playwright/test'
import { jsonValid } from '../../fixtures/route-helpers'
import { useWideLetters } from '../../fixtures/wide-letters'
import { apiErrorEnvelopeSchema } from '../../../../../packages/shared/src/schemas/api-errors'
import {
  payoutRequestSchema,
  transactionSchema,
} from '../../../../../packages/shared/src/schemas/finance/transaction'

const idOf = (i: number) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`
const at = '2026-11-28T00:00:00.000Z'
const row = (i: number, over: object = {}) => ({
  id: idOf(i),
  type: 'SENIOR_INCOME',
  status: 'PENDING',
  amount: '2150.00',
  currency: 'USDT',
  senderId: null,
  senderName: null,
  senderLabel: 'Client',
  receiverId: USERS.senior.id,
  receiverName: `Сеньйор ${i}`,
  receiverLabel: null,
  projectId: PROJECTS[0]!.id,
  projectName: 'Альфа',
  receiptDocumentId: null,
  receiptExternalUrl: null,
  seniorSharePercent: null,
  createdBy: USERS.senior.id,
  txFromAddress: null,
  notes: null,
  salaryMonth: null,
  txHash: null,
  rejectionReason: null,
  payoutRequestId: null as string | null,
  validatedBy: null,
  validatedAt: null,
  txDate: at,
  createdAt: at,
  updatedAt: at,
  ...over,
})
type Row = ReturnType<typeof row>
const many = (n: number, over: object = {}) => Array.from({ length: n }, (_, i) => row(i + 1, over))

async function open(
  page: Page,
  rows: Row[],
  { user = USERS.admin as object, path = '/finance', hold = Promise.resolve() } = {},
) {
  await mockAuthAs(page, user as typeof USERS.admin)
  await page.route(new RegExp(`${API_RE}/transactions(\\?.*)?$`), async (r) => {
    await hold
    await jsonValid(r, transactionSchema.array(), rows)
  })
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
const right = async (l: Locator) => {
  const b = await box(l)
  return Math.round(b.x + b.width)
}
const shot = (page: Page, name: string) =>
  page.screenshot({ path: test.info().outputPath(`${name}.png`) })

for (const width of [641, 700, 768, 820, 899])
  for (const role of ['ADMIN', 'MANAGER'])
    test(`${width}, ${role}: the buttons of the header end where the list ends, on one line`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 900 })
      await open(page, many(2), { user: { ...USERS.admin, role } })
      await expect(page.getByTestId('finance-list-row')).toHaveCount(2)
      await shot(page, `header-${width}-${role}`)
      const create = page.getByTestId('finance-create-transaction-button')
      expect(await right(create)).toBe(await right(page.getByRole('searchbox')))
      const buttons = page.getByTestId(
        /^finance-(salary-gap|check-hash|create-transaction)-button$/,
      )
      const tops = await buttons.evaluateAll((all) =>
        all.map((el) => Math.round(el.getBoundingClientRect().top)),
      )
      expect(new Set(tops).size).toBe(1)
    })

for (const width of [1440, 1920])
  test(`${width}: the count stands at the right edge, with a filter and without`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 })
    await open(page, many(60))
    const count = page.getByTestId('finance-count')
    await expect(count).toContainText('60')
    await shot(page, `count-${width}`)
    const free = await right(count)
    await page.getByRole('button', { name: /^Очікує валідації: 60/ }).click()
    await expect(page).toHaveURL(/queue=validate/)
    expect(free).toBe(await right(count))
    const toolbar = await count.evaluate((el) => {
      const bar = el.parentElement!
      return bar.getBoundingClientRect().right - parseFloat(getComputedStyle(bar).paddingRight)
    })
    expect(Math.abs(free - toolbar)).toBeLessThanOrEqual(1)
  })

for (const [locale, name] of [
  ['uk', 'Очікує валідації'],
  ['en', 'Awaiting validation'],
] as const)
  for (const letters of ['usual', 'wide'])
    test(`320, ${locale}, ${letters} letters: the filter of 120 waiting rows is whole`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: 320, height: 720 })
      if (letters === 'wide') await useWideLetters(page)
      await open(page, many(120), { user: { ...USERS.admin, locale } })
      const pill = page.getByRole('button', { name: `${name}: 120` })
      await expect(pill).toBeVisible()
      await shot(page, `pill-${locale}-${letters}`)
      const frame = pill.locator('..')
      expect(await frame.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
      expect((await box(pill)).height).toBe(44)
      const hidden = await pill.evaluate((el) => [
        el.scrollWidth - el.clientWidth,
        el.scrollHeight - el.clientHeight,
      ])
      expect(hidden).toEqual([0, 0])
    })

// Twelve projects and large amounts: nothing of them is as narrow as in the grey strip.
const SHARES = {
  'one currency': ['USDT'],
  'two currencies': ['USDT', 'EUR'],
  'three currencies': ['USDT', 'EUR', 'UAH'],
  'four currencies': ['USDT', 'EUR', 'UAH', 'USD'],
}
for (const width of [320, 375, 768, 1024, 1280, 1440])
  for (const locale of ['uk', 'en'] as const)
    for (const letters of ['usual', 'wide'])
      test(`${width}, ${locale}, ${letters} letters: the list of a SENIOR stands still when the company share comes`, async ({
        page,
      }) => {
        if (letters === 'wide') await useWideLetters(page)
        await page.setViewportSize({ width, height: 900 })
        // A scrollbar that takes room, as on Linux and Windows: the least room of the strip on any system.
        await page.addInitScript(() =>
          document.addEventListener('DOMContentLoaded', () => {
            const style = document.createElement('style')
            style.textContent = '::-webkit-scrollbar { width: 15px }'
            document.head.append(style)
          }),
        )
        let rows: Row[] = []
        let hold = Promise.resolve()
        await open(page, [], { user: { ...USERS.senior, locale }, path: '/login' })
        await page.route(new RegExp(`${API_RE}/transactions(\\?.*)?$`), async (r) => {
          await hold
          await jsonValid(r, transactionSchema.array(), rows)
        })
        const places: Record<string, unknown> = {}
        const still: Record<string, unknown> = {}
        for (const [name, currencies] of Object.entries(SHARES)) {
          rows = Array.from({ length: 12 }, (_, i) =>
            row(i + 1, {
              status: 'VALIDATED',
              amount: '290000.00',
              currency: currencies[i % currencies.length],
              projectId: idOf(700 + i),
            }),
          )
          let answer = () => {}
          hold = new Promise<void>((done) => (answer = done))
          await page.goto('/finance')
          const grey = page.getByTestId('company-share-cta-loading')
          await expect(grey).toBeVisible()
          const file = `share-${currencies.length}-${width}-${locale}-${letters}`
          await shot(page, `${file}-grey`)
          const search = page.getByRole('searchbox').or(page.getByTestId('finance-search-field'))
          const before = { strip: await box(grey), list: (await box(search.first())).y }
          answer()
          const strip = page.getByTestId('company-share-cta-strip')
          await expect(strip).toBeVisible()
          const pay = strip.getByTestId('company-share-cta-button')
          await expect(pay).toBeInViewport({ ratio: 1 })
          await expect
            .poll(() =>
              pay.evaluate((el) => el.getAnimations().every((a) => a.playState === 'finished')),
            )
            .toBe(true)
          await shot(page, file)
          still[name] = before
          places[name] = { strip: await box(strip), list: (await box(search.first())).y }
        }
        expect(places).toEqual(still)
        // From 1024 px the title has one line, so the strip is no higher than it has to be.
        await page.evaluate(() => document.fonts.ready.then(() => undefined))
        const lines = await page.locator('#company-share-cta-title').evaluate((title) => {
          const text = document.createRange()
          text.selectNodeContents(title)
          return new Set([...text.getClientRects()].map((line) => Math.round(line.top))).size
        })
        expect(width >= 1024 && letters === 'usual' ? lines : 1).toBe(1)
      })

for (const width of [320, 375, 768])
  for (const [name, i, leave] of [
    // The list loads its rows in batches of 50: row 60 is not in the first.
    ['the arrow', 60, (page: Page) => page.getByTestId('back-button').click()],
    ['Back', 40, (page: Page) => page.goBack()],
  ] as const)
    test(`${width}, ${name}: after a reload inside a detail the list stands at its row`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 800 })
      await open(page, many(70))
      const target = page.locator(`li[data-tx-id="${idOf(i)}"]`)
      await page.getByTestId('finance-list-row').nth(49).scrollIntoViewIfNeeded()
      await target.getByRole('button').first().click()
      await expect(page).toHaveURL(new RegExp(`tx=${idOf(i)}`))
      await page.reload()
      await expect(page.getByTestId('transaction-detail-page')).toBeVisible()
      await expect(target).toBeAttached()
      await leave(page)
      await expect(page.getByTestId('transaction-detail-page')).toHaveCount(0)
      await shot(page, `reload-${width}`)
      await expect(target).toBeInViewport({ ratio: 1 })
    })

const PAYOUT = idOf(501)
const payout = {
  id: PAYOUT,
  seniorId: USERS.senior.id,
  seniorName: 'Сеньйор 1',
  incomeAmount: '4300.00',
  payableAmount: '2150.00',
  contractAddress: `0x${'a'.repeat(40)}`,
  txHash: null,
  txFromAddress: null,
  status: 'PENDING',
  transactions: [],
  createdAt: at,
  updatedAt: at,
}
const PAYOUT_ROW = row(1, {
  type: 'PAYOUT',
  status: 'PENDING_PAYMENT',
  senderId: USERS.senior.id,
  senderName: 'Сеньйор 1',
  senderLabel: null,
  receiverId: null,
  receiverName: null,
  receiverLabel: 'COMPANY',
  payoutRequestId: PAYOUT,
})
const message = (page: Page) => page.locator('[data-sonner-toast]')

for (const [width, height] of [
  [375, 667],
  [1440, 900],
] as const) {
  test(`${width}: a refused payment of a payout is told once, in its form`, async ({ page }) => {
    await page.setViewportSize({ width, height })
    await open(page, [PAYOUT_ROW], { user: USERS.senior })
    await page.route(new RegExp(`${API_RE}/payout-requests/${PAYOUT}$`), (r) =>
      jsonValid(r, payoutRequestSchema, payout),
    )
    await page.route(new RegExp(`${API_RE}/payout-requests/${PAYOUT}/pay$`), (r) =>
      jsonValid(
        r,
        apiErrorEnvelopeSchema,
        { statusCode: 400, code: 'FINANCE_TX_REVERTED_ONCHAIN', message: 'reverted' },
        400,
      ),
    )
    await page
      .getByTestId(`tx-row-${PAYOUT_ROW.id}`)
      .or(page.getByTestId('finance-list-row').getByRole('button'))
      .first()
      .click()
    await page.getByTestId('detail-head').waitFor()
    await page.getByRole('button', { name: 'Оплатити' }).last().click()
    const dialog = page.getByTestId('payout-detail-dialog')
    await dialog.getByTestId('payout-detail-tx-hash-input').fill(`0x${'b'.repeat(64)}`)
    await dialog.getByTestId('payout-detail-submit').click()
    const alert = dialog.getByRole('alert')
    await expect(alert).toBeInViewport({ ratio: 0.95 })
    await page.waitForTimeout(500)
    await shot(page, `refused-${width}`)
    await expect(alert).toHaveCount(1)
    await expect(message(page)).toHaveCount(0)
  })

  test(`${width}: a manual confirmation without a connection keeps its reason in the form`, async ({
    page,
    context,
  }) => {
    await page.setViewportSize({ width, height })
    await open(page, [PAYOUT_ROW])
    await page.route(new RegExp(`${API_RE}/payout-requests/${PAYOUT}$`), (r) =>
      jsonValid(r, payoutRequestSchema, payout),
    )
    await page
      .getByTestId(`tx-row-${PAYOUT_ROW.id}`)
      .or(page.getByTestId('finance-list-row').getByRole('button'))
      .first()
      .click()
    await page.getByTestId('row-action-manual-confirm').click()
    const dialog = page.getByTestId('payout-detail-dialog')
    const send = dialog.getByTestId('payout-detail-manual-submit')
    await send.scrollIntoViewIfNeeded()
    await context.setOffline(true)
    await send.click()
    const alert = dialog.getByRole('alert')
    await expect(alert).toBeInViewport({ ratio: 0.95 })
    await expect(alert).not.toBeEmpty()
    await page.waitForTimeout(500)
    await shot(page, `manual-offline-${width}`)
    await expect(message(page)).toHaveCount(0)
    await context.setOffline(false)
    await expect(alert).toBeVisible()
  })
}
