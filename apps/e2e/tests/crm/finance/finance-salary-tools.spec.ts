/**
 * finance-salary-tools.spec.ts: the salary tools of an ADMIN in a real browser: the edit of the manager,
 * the window of the missing salaries and the payment of a salary planned for later. Mocked: the page's
 * own layout, the way to each tool and the number of requests are asked, not the rules of the server.
 */
import { test, expect, API_RE, USERS, mockAuthAs } from '../../fixtures'
import type { MockUser } from '../../fixtures/mock-data'
import type { Locator, Page } from '@playwright/test'
import { jsonValid } from '../../fixtures/route-helpers'
import { salaryMonthGapReportSchema } from '../../../../../packages/shared/src/schemas/finance/income'
import {
  transactionAuditLogListSchema,
  transactionSchema,
} from '../../../../../packages/shared/src/schemas/finance/transaction'
import { userProfileSchema } from '../../../../../packages/shared/src/schemas/users'

const idOf = (i: number) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`
const at = '2026-12-01T00:00:00.000Z'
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
  receiverName: `Розробник із довгим прізвищем ${i}`,
  receiverLabel: null,
  projectId: null,
  projectName: null,
  receiptDocumentId: null,
  receiptExternalUrl: null,
  seniorSharePercent: null,
  createdBy: USERS.admin.id,
  txFromAddress: null,
  notes: null,
  salaryMonth: '2026-12',
  txHash: null,
  managerId: idOf(900),
  managerSharePercent: 20,
  rejectionReason: null,
  payoutRequestId: null,
  validatedBy: null,
  validatedAt: null,
  txDate: at,
  createdAt: at,
  updatedAt: at,
  ...over,
})
const person = (i: number, role: 'JUNIOR' | 'HR', isPaid = true) => ({
  userId: idOf(100 + i),
  displayName: `Людина з довгим іменем та прізвищем ${i}`,
  role,
  expectedAmount: isPaid ? 800 : null,
  projectId: null,
  projectName: null,
  reason: isPaid ? null : 'MISSING_MONTHLY_SALARY',
})
const OPTIONS = userProfileSchema.pick({ id: true, displayName: true, role: true }).array()
const MANAGER = { id: idOf(900), displayName: 'Олена Керівна', role: 'MANAGER' }

async function open(page: Page, width: number, user: MockUser = USERS.admin, over: object = {}) {
  await page.setViewportSize({ width, height: 800 })
  await mockAuthAs(page, user)
  const rows = [row(1, over), row(2, { status: 'PAID' })]
  await page.route(new RegExp(`${API_RE}/transactions(\\?.*)?$`), (r) =>
    jsonValid(r, transactionSchema.array(), rows),
  )
  await page.route(new RegExp(`${API_RE}/transactions/[0-9a-f-]{36}$`), (r) =>
    jsonValid(r, transactionSchema, rows[0]),
  )
  await page.route(new RegExp(`${API_RE}/users(\\?.*)?$`), (r) =>
    jsonValid(r, OPTIONS, [
      { id: USERS.junior.id, displayName: 'Розробник', role: 'JUNIOR' },
      MANAGER,
    ]),
  )
  await page.goto('/finance')
  await expect(page.getByText(/2\s150,00/).first()).toBeVisible()
}

/** Opens the edit of the manager from the menu of the row, or on the phone of its detail, and fills it. */
async function fillManager(page: Page, width: number) {
  const menu = page.getByTestId(`tx-row-menu-${idOf(1)}`)
  if (await menu.isVisible()) {
    await menu.click()
    await page.getByTestId(`tx-row-manager-attribution-${idOf(1)}`).click()
  } else {
    await page.getByTestId('finance-list-row').first().getByRole('button').first().click()
    await page.getByTestId('detail-head').waitFor()
    await page.waitForTimeout(400)
    await shot(page, `detail-${width}`)
    await page.getByTestId('row-action-more').click()
    await page.getByTestId('row-action-attribution').click()
  }
  const dialog = page.getByRole('dialog', { name: 'Змінити менеджера' })
  await expect(dialog).toBeVisible()
  // It opens with what the row has, and nothing is there to save.
  const trigger = page.getByTestId('manager-attribution-manager-trigger')
  await expect(trigger).toHaveText(MANAGER.displayName)
  await expect(page.getByTestId('manager-attribution-percent-input')).toHaveValue('20')
  await expect(page.getByTestId('manager-attribution-save')).toBeDisabled()
  await page.waitForTimeout(600)
  await trigger.click()
  await page.getByRole('option', { name: MANAGER.displayName }).click()
  await page.getByTestId('manager-attribution-percent-input').fill('26')
  return dialog
}

/** Nothing is wider than the screen, and every button of the window is under a finger. */
async function fits(page: Page, scope: Locator, width: number) {
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)
  expect(wide).toBeLessThanOrEqual(0)
  const area = (await scope.boundingBox())!
  expect(area.x).toBeGreaterThanOrEqual(0)
  expect(area.x + area.width).toBeLessThanOrEqual(width)
}
const smallest = (scope: Locator) =>
  scope
    .locator('button:visible, input:visible')
    .evaluateAll((all) => Math.min(...all.map((el) => el.getBoundingClientRect().height)))
const shot = (page: Page, name: string) =>
  page.screenshot({ path: test.info().outputPath(`${name}.png`) })

for (const width of [320, 375, 768, 1024, 1440])
  test.describe(`${width}`, () => {
    const isTouch = width < 1024
    test.use({ hasTouch: isTouch, isMobile: isTouch })

    test('the edit of the manager from the menu of the row', async ({ page }) => {
      await open(page, width)
      const sent: unknown[] = []
      await page.route(
        new RegExp(`${API_RE}/transactions/${idOf(1)}/manager-attribution$`),
        (r) => {
          sent.push(r.request().postDataJSON())
          return jsonValid(r, transactionSchema, row(1))
        },
      )
      const dialog = await fillManager(page, width)
      await fits(page, dialog, width)
      expect(await smallest(dialog)).toBeGreaterThanOrEqual(isTouch ? 44 : 32)
      await shot(page, `manager-${width}`)
      await page.getByTestId('manager-attribution-save').dblclick()
      await expect(dialog).toHaveCount(0)
      await expect(page.getByText(/Менеджера транзакції змінено/).first()).toBeVisible()
      // The second press reached nothing behind the window either.
      await expect(page.getByRole('dialog')).toHaveCount(0)
      expect(sent).toEqual([{ managerId: MANAGER.id, managerSharePercent: 26 }])
    })

    test('a lost answer names what is not known, and «Оновити» finds it saved', async ({
      page,
    }) => {
      await open(page, width)
      const sent = { managerId: MANAGER.id, managerSharePercent: 26 }
      let patches = 0
      await page.route(
        new RegExp(`${API_RE}/transactions/${idOf(1)}/manager-attribution$`),
        (r) => {
          patches += 1
          return r.abort()
        },
      )
      await page.route(new RegExp(`${API_RE}/transactions/${idOf(1)}/audit-log$`), (r) =>
        jsonValid(r, transactionAuditLogListSchema, [
          {
            id: idOf(800),
            action: 'MANAGER_ATTRIBUTION_CHANGE',
            actorId: USERS.admin.id,
            actorName: null,
            metadata: { managerShare: { before: null, after: sent } },
            createdAt: at,
          },
        ]),
      )
      const dialog = await fillManager(page, width)
      await page.getByTestId('manager-attribution-save').click()
      await expect(dialog).toHaveCount(0)
      // The page is loaded again: what was sent is still known.
      await page.goto(`/finance?tx=${idOf(1)}`)
      const notice = page.getByTestId('row-write-unknown-banner')
      await expect(notice).toContainText('зміну менеджера та його відсотка')
      await page.waitForTimeout(400)
      await fits(page, notice, width)
      expect(await smallest(notice)).toBeGreaterThanOrEqual(isTouch ? 44 : 32)
      await shot(page, `lost-${width}`)
      await notice.getByRole('button', { name: 'Оновити' }).click()
      await expect(notice).toHaveCount(0)
      await expect(page.getByText(/Менеджера транзакції змінено/).first()).toBeVisible()
      expect(patches).toBe(1)
    })

    for (const isEarly of [false, true])
      test(`a salary planned for later, ${isEarly ? 'paid today' : 'not payable before its day'}`, async ({
        page,
      }) => {
        const viewer = { ...USERS.junior, id: MANAGER.id, role: 'MANAGER' } as unknown as MockUser
        const planned = { txDate: '2099-04-05T00:00:00.000Z' }
        await open(page, width, isEarly ? USERS.admin : viewer, planned)
        const menu = page.getByTestId(`tx-row-menu-${idOf(1)}`)
        if (await menu.isVisible()) {
          await menu.click()
          await page.getByTestId(`tx-row-pay-salary-${idOf(1)}`).click()
        } else {
          await page
            .locator(`[data-tx-id="${idOf(1)}"]`)
            .getByRole('button')
            .first()
            .click()
          await page.getByTestId('row-action-salary').click()
        }
        const dialog = page.getByTestId('pay-salary-dialog')
        await expect(dialog).toBeVisible()
        await page.waitForTimeout(600)
        await fits(page, dialog, width)
        await shot(page, `planned-${isEarly ? 'early' : 'waits'}-${width}`)
        const submit = page.getByTestId('pay-salary-submit')
        const hint = dialog.getByText(/Найраніша доступна дата: /)
        await expect(submit).toBeEnabled({ enabled: isEarly })
        await expect(hint).toHaveCount(1)
        await expect(hint).toContainText(isEarly ? '01.12.2026' : '05.04.2099')
        // The reason of a blocked button stands above it in full view, wherever the form is scrolled.
        const [says, button] = [(await hint.boundingBox())!, (await submit.boundingBox())!]
        expect(says.y + says.height).toBeLessThanOrEqual(isEarly ? Infinity : button.y - 24)
        await expect(isEarly ? submit : hint).toBeInViewport({ ratio: 1 })
      })

    test('the missing salaries: a double press asks, and a second one sends one request', async ({
      page,
    }) => {
      await open(page, width)
      const missing = [person(1, 'JUNIOR'), person(2, 'HR'), person(3, 'JUNIOR', false)]
      let runs = 0
      await page.route(new RegExp(`${API_RE}/finance/salary-month-gap`), (r) =>
        jsonValid(r, salaryMonthGapReportSchema, {
          month: '2026-11',
          missing: runs ? missing.slice(2) : missing,
        }),
      )
      await page.route(new RegExp(`${API_RE}/finance/salary-month-backfill$`), async (r) => {
        runs += 1
        await new Promise((done) => setTimeout(done, 300))
        return jsonValid(r, salaryMonthGapReportSchema, {
          month: '2026-11',
          missing: missing.slice(2),
        })
      })
      await page.getByTestId('finance-salary-gap-button').click()
      const dialog = page.getByRole('dialog', { name: 'Пропущені зарплати' })
      await expect(dialog.getByRole('listitem')).toHaveCount(3)
      await page.waitForTimeout(400)
      await fits(page, dialog, width)
      expect(await smallest(dialog)).toBeGreaterThanOrEqual(isTouch ? 44 : 32)
      await shot(page, `gap-${width}`)
      // The amounts stand in one column, whatever the length of a name.
      const amounts = await dialog
        .getByText('800,00')
        .evaluateAll((all) => all.map((el) => Math.round(el.getBoundingClientRect().right)))
      expect(new Set(amounts).size).toBe(1)

      const box = (await page.getByTestId('salary-gap-backfill').boundingBox())!
      await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2)
      const question = page.getByRole('alertdialog')
      await expect(question).toBeVisible()
      expect(runs).toBe(0)
      await page.waitForTimeout(600)
      await fits(page, question, width)
      expect(await smallest(question)).toBeGreaterThanOrEqual(isTouch ? 44 : 32)
      await shot(page, `gap-confirm-${width}`)
      await page.getByTestId('salary-gap-backfill-confirm').dblclick()
      await expect(question).toHaveCount(0)
      await expect(dialog.getByRole('listitem')).toHaveCount(1)
      expect(runs).toBe(1)
      // The person without a salary is not accrued either.
      await expect(page.getByText(/Ще без нарахування: 1/)).toBeVisible()
      await shot(page, `gap-after-${width}`)
    })

    test('the missing salaries: the window stands still, and a lost answer is told beside the button', async ({
      page,
    }) => {
      await open(page, width)
      let list = () => {}
      const held = new Promise<void>((done) => (list = done))
      await page.route(new RegExp(`${API_RE}/finance/salary-month-gap`), async (r) => {
        await held
        await jsonValid(r, salaryMonthGapReportSchema, {
          month: '2026-11',
          missing: Array.from({ length: 10 }, (_, i) => person(i, 'JUNIOR')),
        })
      })
      await page.route(new RegExp(`${API_RE}/finance/salary-month-backfill$`), (r) => r.abort())
      await page.getByTestId('finance-salary-gap-button').click()
      const dialog = page.getByTestId('salary-gap-dialog')
      await expect(page.getByTestId('salary-gap-loading')).toBeVisible()
      await page.waitForTimeout(600)
      await page.evaluate(() => document.fonts.ready.then(() => undefined))
      const before = (await dialog.boundingBox())!
      list()
      await expect(dialog.getByRole('listitem')).toHaveCount(10)
      expect((await dialog.boundingBox())!).toEqual(before)

      const button = page.getByTestId('salary-gap-backfill')
      await button.click()
      await page.waitForTimeout(600)
      await page.getByTestId('salary-gap-backfill-confirm').click()
      const notice = page.getByTestId('salary-gap-unknown')
      await expect(notice).toBeInViewport({ ratio: 1 })
      await expect(page.getByRole('alertdialog')).toHaveCount(0)
      await shot(page, `gap-lost-${width}`)
      expect((await dialog.boundingBox())!).toEqual(before)
      const [told, off] = [(await notice.boundingBox())!, (await button.boundingBox())!]
      expect(told.y + told.height).toBeLessThanOrEqual(off.y)
      await expect(button).toBeDisabled()
      // The list stays readable above it.
      const names = (await page.getByTestId('salary-gap-list').boundingBox())!
      expect(told.y - Math.max(names.y, before.y)).toBeGreaterThanOrEqual(56)
    })
  })
