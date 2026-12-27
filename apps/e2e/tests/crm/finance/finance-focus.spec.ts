/**
 * finance-focus.spec.ts: where the focus goes and what a second press does, on the finance page. Only a
 * browser shows it: happy-dom has no text selection of its own and closes a menu without its
 * animation. Mocked: only the page's own behaviour is asked.
 */
import { test, expect, API_RE, USERS, mockAuthAs } from '../../fixtures'
import type { Page } from '@playwright/test'
import { jsonValid } from '../../fixtures/route-helpers'
import { pickKind } from '../../../fixtures/pick-kind'
import { transactionSchema } from '../../../../../packages/shared/src/schemas/finance/transaction'

const DAY_MS = 86_400_000
const at = (daysAgo: number) => new Date(Date.now() - daysAgo * DAY_MS).toISOString()

function row(i: number, over: object = {}) {
  return {
    id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
    type: 'EXPENSE',
    status: 'PAID',
    amount: '200.00',
    currency: 'USD',
    senderId: USERS.admin.id,
    senderName: USERS.admin.displayName,
    senderLabel: null,
    receiverId: null,
    receiverName: null,
    receiverLabel: `Витрата ${i}`,
    projectId: null,
    projectName: null,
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
    txDate: at(Math.floor(i / 3)),
    createdAt: at(Math.floor(i / 3)),
    updatedAt: at(Math.floor(i / 3)),
    ...over,
  }
}

async function openTable(page: Page, rows: object[], width = 1440) {
  await page.setViewportSize({ width, height: 900 })
  await mockAuthAs(page, USERS.admin)
  await page.route(new RegExp(`${API_RE}/transactions(\\?.*)?$`), (r) =>
    jsonValid(r, transactionSchema.array(), rows),
  )
  await page.goto('/finance')
  await expect(page.locator('tr[data-tx-id]').first()).toBeVisible()
}

const sheet = (page: Page) => page.getByRole('dialog')
const MOVES = [
  [20, 10],
  [24, 12],
  [30, -20],
  [30, -200],
  [-200, -200],
] as const
const inside = (page: Page) =>
  sheet(page).evaluate((el) => el.contains(document.activeElement) && el !== document.activeElement)

for (const width of [1280, 1440])
  for (const item of ['admin-edit', 'attach-receipt'])
    test(`${width}: «${item}» in the menu of a row gives the focus to the form`, async ({
      page,
    }) => {
      await openTable(
        page,
        [row(1, { receiptExternalUrl: 'https://drive.example.com/r.pdf' })],
        width,
      )
      await page.getByTestId(/^tx-row-menu-/).click()
      const choice = page.getByTestId(new RegExp(`^tx-row-${item}-`))
      const { x, y } = (await choice.boundingBox())!
      await choice.click()
      // The hand moves on while the menu leaves: over its items, then out of it.
      for (const [dx, dy] of MOVES) await page.mouse.move(x + dx, y + dy)
      await expect(sheet(page)).toBeVisible()
      await expect(page.getByRole('menu')).toHaveCount(0)
      await page.waitForTimeout(500)
      expect(await inside(page)).toBe(true)
    })

for (const [form, over, open] of [
  ['the edit form', { amount: '1060.55' }, 'tx-row-admin-edit-'],
  [
    'pay salary',
    { type: 'SALARY', status: 'PENDING', amount: '1060.55', receiverId: USERS.junior.id },
    'tx-row-pay-salary-',
  ],
] as const)
  test(`a filled amount of ${form} is replaced by what is typed after Tab, Shift+Tab and a click`, async ({
    page,
  }) => {
    await openTable(page, [row(1, over)])
    await page.getByTestId(/^tx-row-menu-/).click()
    await page.getByTestId(new RegExp(`^${open}`)).click()
    const amount = sheet(page).getByTestId('amount-currency-amount-input')
    await expect(amount).toHaveValue(/60[.,]55$/)
    await amount.focus()
    for (const [away, back, typed] of [
      ['Tab', 'Shift+Tab', '70'],
      ['Shift+Tab', 'Tab', '80'],
    ] as const) {
      await page.keyboard.press(away)
      await expect(amount).not.toBeFocused()
      await page.keyboard.press(back)
      await expect(amount).toBeFocused()
      await page.keyboard.type(typed)
      await expect(amount).toHaveValue(typed)
    }
    await page.keyboard.press('Tab')
    await amount.click()
    await page.keyboard.type('90')
    await expect(amount).toHaveValue('90')
  })

test('the corner X closes a window with a wrong field at the first click', async ({ page }) => {
  await openTable(page, [
    row(1, { type: 'SALARY', status: 'PENDING', receiverId: USERS.junior.id }),
  ])
  // High enough for the window to grow when the error line appears: that moves the X away.
  await page.setViewportSize({ width: 1440, height: 1300 })
  await page.getByTestId(/^tx-row-menu-/).click()
  await page.getByTestId(/^tx-row-pay-salary-/).click()
  const dialog = page.getByTestId('pay-salary-dialog')
  await dialog.getByTestId('amount-currency-amount-input').fill('1 0')
  // The window stands still before the press.
  await page.waitForTimeout(700)
  // Between the press and the release, as a hand does: the error line had the time to appear. Near the
  // lower edge: the X is 44 px high and moved 20 px, so its middle would stay under the pointer.
  await dialog.getByTestId('dialog-close').click({ delay: 200, position: { x: 22, y: 42 } })
  await expect(dialog).toHaveCount(0)
})

/** What has the focus, as the row it belongs to: its id, or the element itself outside of a row. */
const focusedRow = (page: Page) =>
  page.evaluate(() => {
    const active = document.activeElement
    const row = active?.closest<HTMLElement>('tr[data-tx-id]')
    return row?.dataset.txId ?? active?.outerHTML.slice(0, 80) ?? 'nothing'
  })

for (const item of ['tx-row-admin-edit-', 'tx-row-delete-'])
  test(`Esc in what «${item}» of the menu opened gives the focus back to the row`, async ({
    page,
  }) => {
    const rows = [row(1), row(2), row(3)]
    await openTable(page, rows)
    const { id } = rows[1]!
    await page.getByTestId(`tx-row-menu-${id}`).click()
    await page.getByTestId(`${item}${id}`).click()
    await expect(sheet(page)).toBeVisible()
    // A question about money keeps the first half second to itself.
    await page.waitForTimeout(600)
    await page.keyboard.press('Escape')
    await expect(sheet(page)).toHaveCount(0)
    await expect.poll(() => focusedRow(page)).toBe(id)
  })

for (const by of ['the button', 'the key C'])
  for (const answerMs of [0, 600])
    test(`a saved create opened with ${by} gives the focus to its row, answer after ${answerMs} ms`, async ({
      page,
    }) => {
      const saved = row(9, { amount: '70.00', receiverLabel: 'Хостинг', txDate: at(0) })
      const rows = [row(1), row(2)]
      await openTable(page, rows)
      await page.route(new RegExp(`${API_RE}/transactions/expense$`), async (r) => {
        await new Promise((done) => setTimeout(done, answerMs))
        rows.unshift(saved)
        return jsonValid(r, transactionSchema, saved, 201)
      })
      if (by === 'the button') await page.getByTestId('finance-create-transaction-button').click()
      else {
        await page.locator('tr[data-tx-id]').first().focus()
        await page.keyboard.press('c')
      }
      await pickKind(page, 'expense')
      await sheet(page).getByTestId('amount-currency-amount-input').fill('70')
      await sheet(page).getByTestId('create-transaction-expense-category-input').fill('Хостинг')
      await sheet(page).getByTestId('receipt-input-mode-url').click()
      await sheet(page)
        .getByTestId('receipt-input-url-field')
        .fill('https://drive.example.com/receipt.pdf')
      await sheet(page).getByTestId('create-transaction-submit').click()
      await expect(sheet(page)).toHaveCount(0)
      await expect(page.locator(`tr[data-tx-id="${saved.id}"]`)).toBeVisible()
      await page.waitForTimeout(300)
      expect(await focusedRow(page)).toBe(saved.id)
    })

test('a saved edit opened from the menu gives the focus to its row', async ({ page }) => {
  const rows = [row(1), row(2), row(3)]
  await openTable(page, rows)
  const { id } = rows[1]!
  await page.route(new RegExp(`${API_RE}/transactions/${id}/admin-edit$`), (r) =>
    jsonValid(r, transactionSchema, { ...rows[1], notes: 'Нотатка' }),
  )
  await page.route(new RegExp(`${API_RE}/transactions/${id}$`), (r) =>
    jsonValid(r, transactionSchema, rows[1]),
  )
  await page.getByTestId(`tx-row-menu-${id}`).click()
  await page.getByTestId(`tx-row-admin-edit-${id}`).click()
  await sheet(page).locator('textarea').fill('Нотатка')
  await page.getByTestId('admin-edit-save').click()
  await expect(sheet(page)).toHaveCount(0)
  await expect.poll(() => focusedRow(page)).toBe(id)
})

test('one click of the mouse on the button names the wrong hash and goes back to its field', async ({
  page,
}) => {
  await openTable(page, [row(1, { type: 'PAYOUT', status: 'PENDING_PAYMENT' })])
  let writes = 0
  page.on('request', (r) => {
    if (r.method() !== 'GET' && r.url().includes('/payout')) writes += 1
  })
  await page.getByTestId(/^tx-row-menu-/).click()
  await page.getByTestId(/^confirm-payout-button-/).click()
  const hash = page.getByTestId('confirm-payout-tx-hash')
  await page.waitForTimeout(600)
  await page.getByTestId('confirm-payout-admin-select').click()
  await page.getByRole('option').first().click()
  await page.waitForTimeout(300)
  await hash.click()
  await page.keyboard.type('0xabc')
  const { x, y, width } = (await page.getByTestId('confirm-payout-submit').boundingBox())!
  // Near its upper edge: the line of the error makes the window higher and moves the button.
  await page.mouse.move(x + width / 2, y + 3)
  await page.mouse.down()
  await page.waitForTimeout(80)
  await page.mouse.up()
  await expect(hash).toHaveAttribute('aria-invalid', 'true')
  await expect(hash).toBeFocused()
  expect(writes).toBe(0)
})
