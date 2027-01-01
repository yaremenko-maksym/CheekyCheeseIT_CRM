/**
 * finance-transfer-marks.spec.ts: two signs of the finance screens in a real browser, on every layout.
 * The mark of a transfer that two records name, and the «archived» mark and the day of the rate in
 * the add-transaction sheet. Mocked: where the signs stand is asked, not the rules of the server.
 */
import { test, expect, API_RE, USERS, PROJECTS, mockAuthAs } from '../../fixtures'
import { mockExchangeRate } from '../../fixtures/mock-routes-finance'
import { jsonValid } from '../../fixtures/route-helpers'
import { pickKind } from '../../../fixtures/pick-kind'
import { transactionSchema } from '../../../../../packages/shared/src/schemas/finance/transaction'
import { projectSchema } from '../../../../../packages/shared/src/schemas/projects'

const ROW = '00000000-0000-4000-8000-000000000001'
const at = '2026-12-01T00:00:00.000Z'

const INCOME = {
  id: ROW,
  type: 'ADMIN_INCOME',
  status: 'PENDING',
  amount: '12150.00',
  currency: 'USDT',
  senderId: null,
  senderName: null,
  senderLabel: null,
  receiverId: USERS.admin.id,
  receiverName: USERS.admin.displayName,
  receiverLabel: null,
  projectId: PROJECTS[0]!.id,
  projectName: 'Платформа для навчання з довгою назвою',
  receiptDocumentId: null,
  receiptExternalUrl: `https://etherscan.io/tx/0x${'a'.repeat(64)}`,
  seniorSharePercent: null,
  createdBy: USERS.admin.id,
  txFromAddress: null,
  notes: null,
  salaryMonth: null,
  txHash: `0x${'a'.repeat(64)}`,
  isTransferShared: true,
  rejectionReason: null,
  payoutRequestId: null,
  validatedBy: null,
  validatedAt: null,
  txDate: at,
  createdAt: at,
  updatedAt: at,
}

for (const width of [320, 820, 1440]) {
  test(`${width}px: the mark of a shared transfer, in the list and in the details`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 })
    await mockAuthAs(page, USERS.admin)
    await page.route(new RegExp(`${API_RE}/transactions(\\?.*)?$`), (r) =>
      jsonValid(r, transactionSchema.array(), [
        INCOME,
        { ...INCOME, id: ROW.replace(/1$/, '2'), isTransferShared: false },
      ]),
    )
    await page.route(new RegExp(`${API_RE}/transactions/${ROW}$`), (r) =>
      jsonValid(r, transactionSchema, INCOME),
    )
    await page.goto('/finance')
    const badge = page.getByTestId('tx-shared-transfer-badge').filter({ visible: true })
    await expect(badge).toHaveCount(1)
    await expect(badge).toBeInViewport({ ratio: 1 })
    // The marks leave the name its width: it stands on one line.
    const names = page
      .locator('[data-testid=finance-list-row], tr[data-testid^=tx-row-]')
      .getByText(USERS.admin.displayName, { exact: true })
    await expect(names).toHaveCount(2)
    for (const name of await names.all()) {
      expect((await name.boundingBox())!.height).toBeLessThanOrEqual(24)
    }
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      ),
    ).toBeLessThanOrEqual(0)
    await page.screenshot({ path: test.info().outputPath(`list-${width}.png`) })

    await badge.click()
    await page.getByTestId('detail-head').waitFor()
    const note = page.getByTestId('tx-shared-transfer-note')
    await expect(note).toBeInViewport({ ratio: 1 })
    await page.screenshot({ path: test.info().outputPath(`detail-${width}.png`) })
  })

  test(`${width}px: an archived project and the day of the rate in the add sheet`, async ({
    page,
  }) => {
    const name = 'Платформа для навчання з довгою назвою'
    await page.setViewportSize({ width, height: 800 })
    await mockAuthAs(page, USERS.admin)
    await page.route(new RegExp(`${API_RE}/projects\\?archived=true$`), (r) =>
      jsonValid(r, projectSchema.array(), [
        { ...PROJECTS[1]!, name, paymentType: 'USDT', archivedAt: at, status: 'ACTIVE' },
      ]),
    )
    await mockExchangeRate(page, { date: '20261231', rateDate: '20261224', stale: true })
    await page.goto('/finance')
    await page.getByTestId('finance-create-transaction-button').click()
    const sheet = page.getByTestId('create-transaction-dialog')
    await pickKind(sheet, 'admin_income')
    const project = sheet.getByTestId('create-transaction-project-trigger')
    await project.click()
    await page.getByRole('option', { name }).click()
    const mark = project.getByText('(в архіві)')
    await expect(mark).toBeInViewport({ ratio: 1 })
    expect(await mark.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0)
    const markBox = (await mark.boundingBox())!
    const chevronBox = (await project.locator('svg').boundingBox())!
    expect(Math.round(chevronBox.x - markBox.x - markBox.width)).toBeGreaterThanOrEqual(8)

    await pickKind(sheet, 'expense')
    await sheet.getByRole('combobox', { name: /Валюта/ }).click()
    await page.getByRole('option', { name: 'UAH' }).click()
    await sheet.getByTestId('amount-currency-amount-input').fill('4150')
    const rate = sheet.getByTestId('create-transaction-rate-date-note')
    await expect(rate).toContainText('застосовано курс за 24.12.2026')
    await rate.scrollIntoViewIfNeeded()
    await expect(rate).toBeInViewport({ ratio: 1 })
    expect(await sheet.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0)
    await page.screenshot({ path: test.info().outputPath(`sheet-${width}.png`) })
  })
}

test('375 and 320px: a mark keeps its distance from the project name, or starts a line of its own', async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 800 })
  await mockAuthAs(page, USERS.admin)
  await page.route(new RegExp(`${API_RE}/transactions(\\?.*)?$`), (r) =>
    jsonValid(r, transactionSchema.array(), [
      // A small paid amount without a receipt leaves the line its width: the mark fits beside the name.
      {
        ...INCOME,
        type: 'EXPENSE',
        status: 'PAID',
        amount: '5.00',
        projectName: 'Я',
        receiptExternalUrl: null,
      },
      { ...INCOME, id: ROW.replace(/1$/, '2') },
    ]),
  )
  await page.goto('/finance')
  const badges = page.getByTestId('tx-shared-transfer-badge').filter({ visible: true })
  await expect(badges).toHaveCount(2)
  const place = (i: number) =>
    badges.nth(i).evaluate((badge) => {
      const marks = badge.parentElement!
      const line = marks.parentElement!
      const text = document.createRange()
      text.selectNodeContents(line.firstChild!)
      const last = [...text.getClientRects()].at(-1)!
      const box = badge.getBoundingClientRect()
      return {
        isBeside: box.top < last.bottom && last.top < box.bottom,
        gap: Math.round(box.left - last.right),
        indent: Math.round(box.left - line.getBoundingClientRect().left),
      }
    })
  expect(await place(0)).toEqual({ isBeside: true, gap: 8, indent: expect.any(Number) })
  await page.setViewportSize({ width: 320, height: 800 })
  expect(await place(1)).toEqual({ isBeside: false, gap: expect.any(Number), indent: 0 })
})
