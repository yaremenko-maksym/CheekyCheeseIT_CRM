/**
 * finance-payout-manual.spec.ts: an ADMIN confirms a payout by hand from its details, and what its payer
 * reads before the transfer, in a real browser.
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

// The person copies this number into a wallet, so none of it may be cut, rounded or broken in two.
for (const locale of ['uk', 'en'] as const) {
  test(`${locale}, 320px: the amount to transfer is shown with all its decimals, in one line`, async ({
    page,
  }) => {
    const shown = locale === 'uk' ? /123\s456,123456\sUSDT/ : /123,456\.123456\sUSDT/
    const request = { ...payout(false), payableAmount: '123456.123456' }
    await page.setViewportSize({ width: 320, height: 800 })
    await mockAuthAs(page, { ...USERS.senior, locale })
    await page.route(new RegExp(`${API_RE}/transactions(\\?.*)?$`), (r) =>
      jsonValid(r, transactionSchema.array(), [row(false)]),
    )
    await page.route(new RegExp(`${API_RE}/transactions/${ROW}$`), (r) =>
      jsonValid(r, transactionSchema, row(false)),
    )
    await page.route(new RegExp(`${API_RE}/payout-requests/${PAYOUT}$`), (r) =>
      jsonValid(r, payoutRequestSchema, request),
    )
    await page.goto('/finance')
    const line = page.getByTestId('finance-list-row').getByRole('button')
    await page.getByTestId(`tx-row-${ROW}`).or(line).first().click()
    await page.getByTestId('row-action-pay').click()
    const dialog = page.getByTestId('payout-detail-dialog')
    await expect(dialog.getByTestId('payout-detail-payable')).toBeVisible()
    await page.waitForTimeout(400)
    await page.screenshot({ path: test.info().outputPath(`amount-${locale}.png`) })
    for (const id of ['payout-detail-payable', 'payout-detail-instruction']) {
      const place = dialog.getByTestId(id)
      await expect(place).toContainText(shown)
      const number = await place.evaluate((el, pattern) => {
        const texts = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
        const range = document.createRange()
        while (texts.nextNode()) {
          const found = new RegExp(pattern).exec(texts.currentNode.textContent ?? '')
          if (!found) continue
          range.setStart(texts.currentNode, found.index)
          range.setEnd(texts.currentNode, found.index + found[0].length)
        }
        const boxes = [...range.getClientRects()]
        return {
          lines: new Set(boxes.map((box) => Math.round(box.top))).size,
          right: Math.max(...boxes.map((box) => box.right)),
        }
      }, shown.source)
      expect(number.lines).toBe(1)
      const around = (await dialog.boundingBox())!
      expect(number.right).toBeLessThanOrEqual(around.x + around.width - 16)
    }
    expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0)
  })
}

const INCOME = '00000000-0000-4000-8000-000000000002'
const income = {
  ...row(false),
  id: INCOME,
  type: 'SENIOR_INCOME',
  status: 'VALIDATED',
  currency: 'USDT',
  senderId: null,
  senderName: null,
  senderLabel: 'Client',
  receiverId: USERS.senior.id,
  receiverName: NAME,
  receiverLabel: null,
  payoutRequestId: null,
}

// Another transfer is the cost of a paid payout that still tells how to pay.
for (const width of [320, 1440])
  for (const locale of ['uk', 'en'] as const)
    for (const way of ['the payout', 'the company share'])
      test(`${width}, ${locale}, ${way}: once it is paid the window shows no instruction to transfer, and the amount stays where it is`, async ({
        page,
      }) => {
        const shot = (name: string) => page.screenshot({ path: test.info().outputPath(name) })
        const isShare = way === 'the company share'
        let isPaid = false
        let accept = () => {}
        const accepted = new Promise<void>((done) => (accept = done))
        await page.setViewportSize({ width, height: 800 })
        await mockAuthAs(page, { ...USERS.senior, locale })
        const rows = () => [isShare ? income : row(isPaid)]
        await page.route(new RegExp(`${API_RE}/transactions(\\?.*)?$`), (r) =>
          jsonValid(r, transactionSchema.array(), rows()),
        )
        await page.route(new RegExp(`${API_RE}/transactions/[0-9a-f-]{36}$`), (r) =>
          jsonValid(r, transactionSchema, rows()[0]),
        )
        await page.route(new RegExp(`${API_RE}/payout-requests$`), (r) =>
          r.request().method() === 'POST'
            ? jsonValid(r, payoutRequestSchema, payout(false), 201)
            : r.fallback(),
        )
        await page.route(new RegExp(`${API_RE}/payout-requests/${PAYOUT}$`), (r) =>
          jsonValid(r, payoutRequestSchema, {
            ...payout(isPaid),
            txHash: isPaid ? `0x${'ab'.repeat(32)}` : null,
          }),
        )
        await page.route(new RegExp(`${API_RE}/payout-requests/${PAYOUT}/pay$`), async (r) => {
          await accepted
          isPaid = true
          await jsonValid(r, payoutRequestSchema, payout(true))
        })
        await page.goto('/finance')
        if (isShare) {
          await page.getByTestId('company-share-cta-button').click()
          await page.getByTestId('company-share-create-payout').click()
        } else {
          const line = page.getByTestId('finance-list-row').getByRole('button')
          await page.getByTestId(`tx-row-${ROW}`).or(line).first().click()
          await page.getByTestId('row-action-pay').click()
        }
        const window = page.getByTestId(
          isShare ? 'company-share-payout-modal' : 'payout-detail-dialog',
        )
        const amount = window.getByTestId('payout-detail-payable')
        await expect(window.getByTestId('payout-detail-instruction')).toBeVisible()
        await expect(window.getByTestId('payout-detail-copy-address')).toBeVisible()
        await window.getByTestId('payout-detail-tx-hash-input').fill(`0x${'ab'.repeat(32)}`)
        await page.evaluate(() => document.fonts.ready.then(() => undefined))
        await window
          .getByTestId(isShare ? 'company-share-submit-payment' : 'payout-detail-submit')
          .click()
        await expect(window.getByTestId('payout-detail-on-chain-status')).toHaveAttribute(
          'data-status',
          'validating',
        )
        await shot('sent.png')
        await page.waitForTimeout(300)
        // Every place the amount has from the last moment of the wait to the paid payout.
        const y = Math.round((await amount.boundingBox())!.y)
        const places = amount.evaluate(
          (el) =>
            new Promise<number[]>((done) => {
              const seen = new Set<number>()
              const end = performance.now() + 900
              const step = () => {
                seen.add(Math.round(el.getBoundingClientRect().y))
                if (performance.now() < end) requestAnimationFrame(step)
                else done([...seen])
              }
              step()
            }),
        )
        accept()
        await expect(window.getByRole('link', { name: /Etherscan/ })).toBeVisible()
        await shot('paid.png')
        await expect(window.getByTestId('payout-detail-instruction')).toHaveCount(0)
        await expect(window.getByTestId('payout-detail-contract-address')).toHaveCount(0)
        await expect(window.getByTestId('payout-detail-copy-address')).toHaveCount(0)
        await expect(window.getByTestId('payout-detail-payable-label')).toHaveText(
          locale === 'uk' ? 'Оплачено' : 'Paid',
        )
        await expect(window).not.toContainText(/\bPAID\b/)
        expect(await places).toEqual([y])
      })
