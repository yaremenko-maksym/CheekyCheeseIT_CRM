/**
 * finance-payout-manual.spec.ts: an ADMIN confirms a payout by hand from its details, in a real browser.
 * Mocked: the way to the form, its size and what it sends are asked, not the rules of the server.
 */
import { test, expect, API_RE, USERS, mockAuthAs } from '../../fixtures'
import { jsonValid } from '../../fixtures/route-helpers'
import {
  payoutRequestSchema,
  transactionSchema,
} from '../../../../../packages/shared/src/schemas/finance/transaction'

const ROW = '00000000-0000-4000-8000-000000000001'
const PAYOUT = '00000000-0000-4000-8000-000000000501'
const at = '2026-12-01T00:00:00.000Z'
const NAME = 'Сеньйор із довгим іменем та прізвищем'

const row = (isPaid: boolean) => ({
  id: ROW,
  type: 'PAYOUT',
  status: isPaid ? 'PAID' : 'PENDING_PAYMENT',
  amount: '2150.00',
  currency: 'USDT',
  senderId: USERS.senior.id,
  senderName: NAME,
  senderLabel: null,
  receiverId: null,
  receiverName: null,
  receiverLabel: 'COMPANY',
  projectId: null,
  projectName: null,
  receiptDocumentId: null,
  receiptExternalUrl: null,
  seniorSharePercent: null,
  createdBy: USERS.senior.id,
  txFromAddress: null,
  notes: null,
  salaryMonth: null,
  txHash: null,
  rejectionReason: null,
  payoutRequestId: PAYOUT,
  validatedBy: null,
  validatedAt: null,
  txDate: at,
  createdAt: at,
  updatedAt: at,
})
const payout = (isPaid: boolean) => ({
  id: PAYOUT,
  seniorId: USERS.senior.id,
  seniorName: NAME,
  incomeAmount: '4300.00',
  payableAmount: '2150.00',
  contractAddress: `0x${'a'.repeat(40)}`,
  txHash: null,
  txFromAddress: null,
  status: isPaid ? 'PAID' : 'PENDING',
  transactions: [],
  createdAt: at,
  updatedAt: at,
})

for (const width of [320, 820, 1440]) {
  test(`${width}px: from the row to the paid payout, in one request`, async ({ page }) => {
    const shot = (name: string) =>
      page.screenshot({ path: test.info().outputPath(`${name}-${width}.png`) })
    let isPaid = false
    const sent: unknown[] = []
    await page.setViewportSize({ width, height: 800 })
    await mockAuthAs(page, USERS.admin)
    await page.route(new RegExp(`${API_RE}/transactions(\\?.*)?$`), (r) =>
      jsonValid(r, transactionSchema.array(), [row(isPaid)]),
    )
    await page.route(new RegExp(`${API_RE}/transactions/${ROW}$`), (r) =>
      jsonValid(r, transactionSchema, row(isPaid)),
    )
    await page.route(new RegExp(`${API_RE}/payout-requests/${PAYOUT}$`), (r) =>
      jsonValid(r, payoutRequestSchema, payout(isPaid)),
    )
    await page.route(new RegExp(`${API_RE}/payout-requests/${PAYOUT}/manual-confirm$`), (r) => {
      sent.push(r.request().postDataJSON())
      isPaid = true
      return jsonValid(r, payoutRequestSchema, payout(true))
    })
    await page.goto('/finance')
    const line = page.getByTestId('finance-list-row').getByRole('button')
    await page.getByTestId(`tx-row-${ROW}`).or(line).first().click()
    await page.getByTestId('detail-head').waitFor()
    await page.waitForTimeout(400)

    const entry = page.getByTestId('row-action-manual-confirm')
    await expect(entry).toBeInViewport({ ratio: 1 })
    await shot('entry')
    const heights = [(await entry.boundingBox())!.height]
    await entry.click()

    const dialog = page.getByTestId('payout-detail-dialog')
    const send = page.getByTestId('payout-detail-manual-submit')
    await expect(send).toBeVisible()
    await expect(dialog.getByTestId('payout-detail-payable')).toContainText(/2\s150,00/)
    await expect(dialog.getByTestId('payout-detail-tx-hash-input')).toHaveCount(0)
    await expect(dialog.getByTestId('payout-detail-contract-address')).toHaveCount(0)
    await page.waitForTimeout(400)
    await shot('form-top')

    const usdt = dialog.getByRole('radio', { name: 'USDT' })
    await usdt.click()
    const hash = dialog.getByTestId('payout-detail-manual-tx-hash')
    for (const control of [usdt, hash, send, dialog.getByTestId('payout-detail-txdate')]) {
      await control.scrollIntoViewIfNeeded()
      heights.push((await control.boundingBox())!.height)
    }
    expect(Math.min(...heights)).toBeGreaterThanOrEqual(width < 1024 ? 44 : 24)
    expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0)

    await dialog.getByRole('radio', { name: 'Готівка' }).click()
    await dialog.getByTestId('payout-detail-manual-note').fill('Передано особисто')
    await send.scrollIntoViewIfNeeded()
    await shot('form-end')
    await send.dblclick()

    await expect(send).toHaveCount(0)
    await expect(entry).toHaveCount(0)
    await expect(page.getByText(/Оплачено/).first()).toBeVisible()
    await shot('after')
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({ method: 'CASH', note: 'Передано особисто' })
  })
}
