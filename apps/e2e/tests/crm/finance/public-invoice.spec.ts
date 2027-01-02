/**
 * public-invoice.spec.ts: what only a browser shows of the public invoice: the pages of its print
 * and the room its amount has on the narrowest phone.
 */
import { test, expect, API_RE, USERS } from '../../fixtures'
import type { Page } from '@playwright/test'
import { jsonValid } from '../../fixtures/route-helpers'
import { invoiceVerifyResponseSchema } from '../../../../../packages/shared/src/schemas/invoices'

const TX_ID = '11111111-1111-4111-8111-1111111111aa'

async function openInvoice(page: Page, over: object = {}) {
  const [admin, senior] = [USERS.admin.displayName, USERS.senior.displayName]
  const signature = { signedAt: '2026-05-10T12:00:00.000Z', pdfHashShort: 'cafebabe' }
  await page.route(new RegExp(`${API_RE}/invoices/verify/${TX_ID}$`), (r) =>
    jsonValid(r, invoiceVerifyResponseSchema, {
      transactionId: TX_ID,
      type: 'SENIOR_INCOME',
      amount: '1500.00',
      currency: 'USDT',
      status: 'SIGNED',
      mixedCurrency: null,
      signatures: [
        { role: 'COMPANY', signerName: admin, ...signature },
        { role: 'COUNTERPARTY', signerName: senior, ...signature },
      ],
      ...over,
    }),
  )
  await page.goto(`/invoice/v/${TX_ID}`)
  await expect(page.getByTestId('invoice-verify-success')).toBeVisible()
}

test('a signed invoice prints on one page', async ({ page }) => {
  await openInvoice(page)
  const pdf = (await page.pdf({ preferCSSPageSize: true, format: 'A4' })).toString('latin1')
  expect(pdf.match(/\/Type\s*\/Page\b/g)).toHaveLength(1)
})

for (const width of [320, 375])
  test(`${width}: an amount of nine digits stays inside its card`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 })
    await openInvoice(page, { amount: '123456789.12' })
    const over = () =>
      page.getByTestId('invoice-verify-amount').evaluate((el) => {
        const text = document.createRange()
        text.selectNodeContents(el)
        const { left, right } = text.getBoundingClientRect()
        const card = el.closest('article')!.getBoundingClientRect()
        return Math.max(card.left + 16 - left, right - (card.right - 16))
      })
    const lines = () =>
      page
        .getByTestId('invoice-verify-amount')
        .evaluate((el) => el.clientHeight / parseFloat(getComputedStyle(el).lineHeight))
    // In a font of the system first, before the page has its own.
    expect(await over()).toBeLessThanOrEqual(0)
    await page.evaluate(() => document.fonts.load('700 22px Inter', '123 USDT'))
    // Another system draws the same font wider; the amount has room for that on its one line.
    await page.addStyleTag({
      content: '[data-testid="invoice-verify-amount"] { letter-spacing: 0.02em !important }',
    })
    expect(await over()).toBeLessThanOrEqual(0)
    expect(await lines()).toBe(1)
  })
