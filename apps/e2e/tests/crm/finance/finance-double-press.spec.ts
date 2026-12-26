/**
 * finance-double-press.spec.ts: a question about money opens under the finger that asked for it, so
 * the second tap of a double tap must neither answer nor close it. Only a browser hits a control by
 * its place. Mocked: no write reaches a server.
 */
import { test, expect, API_RE, USERS, mockAuthAs } from '../../fixtures'
import type { Locator, Page } from '@playwright/test'
import { jsonValid } from '../../fixtures/route-helpers'
import { transactionSchema } from '../../../../../packages/shared/src/schemas/finance/transaction'

const NOW = new Date().toISOString()
const row = (over: object = {}) => ({
  id: '00000000-0000-4000-8000-000000000001',
  type: 'EXPENSE',
  status: 'PAID',
  amount: '200.00',
  currency: 'USD',
  senderId: USERS.admin.id,
  senderName: USERS.admin.displayName,
  senderLabel: null,
  receiverId: null,
  receiverName: null,
  receiverLabel: 'Hosting',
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
  txDate: NOW,
  createdAt: NOW,
  updatedAt: NOW,
  ...over,
})
const JUNIOR = {
  receiverId: USERS.junior.id,
  receiverName: USERS.junior.displayName,
  receiverLabel: null,
}

const middle = async (l: Locator) => {
  const { x, y, width, height } = (await l.boundingBox())!
  return [x + width / 2, y + height / 2] as const
}
const openDetail = (page: Page) =>
  page.getByTestId('finance-list-row').getByRole('button').first().tap()

type MockedUser = (typeof USERS)[keyof typeof USERS]

interface Question {
  name: string
  row: object
  /** Brings the button that asks on the screen. */
  launcher: (page: Page) => Promise<Locator>
  question: string
  answer: string
  back: string
  /** Its answer needs nothing else to be filled. */
  isReady?: boolean
}
const action = (key: string) => async (page: Page) => {
  await openDetail(page)
  return page.getByTestId(`row-action-${key}`)
}

/** The finance page over one row; no write gets through, they are only counted. */
async function openFinance(page: Page, tx: object, user: MockedUser = USERS.admin) {
  const sent = { writes: 0 }
  await mockAuthAs(page, user as typeof USERS.admin)
  await page.route(new RegExp(`${API_RE}/transactions(\\?.*)?$`), (r) =>
    jsonValid(r, transactionSchema.array(), [tx]),
  )
  await page.route(new RegExp(`${API_RE}/transactions/[^?]+$`), (r) => {
    if (r.request().method() === 'GET') return jsonValid(r, transactionSchema, tx)
    sent.writes += 1
    return r.abort()
  })
  await page.goto('/finance')
  return sent
}

const fromMenu = (key: string) => async (page: Page) => {
  await openDetail(page)
  await page.getByTestId('row-action-more').tap()
  return page.getByTestId(`row-action-${key}`)
}

const QUESTIONS: Question[] = [
  {
    name: 'edit',
    row: row({ ...JUNIOR, type: 'SALARY', status: 'PENDING', salaryMonth: '2026-11' }),
    launcher: async (page) => {
      const save = page.getByTestId('admin-edit-save')
      if (!(await save.isVisible())) {
        await openDetail(page)
        const edit = page.getByTestId('row-action-edit')
        if (!(await edit.isVisible())) await page.getByTestId('row-action-more').tap()
        await edit.tap()
        await page.getByTestId('amount-currency-amount-input').fill('70')
      }
      return save
    },
    question: 'edit-confirm-money',
    answer: 'edit-confirm-money-save',
    back: 'edit-confirm-money-back',
    isReady: true,
  },
  {
    name: 'validate',
    row: row({ ...JUNIOR, type: 'SENIOR_INCOME', status: 'PENDING', senderId: null }),
    launcher: async (page) => {
      const confirm = page.getByTestId('validate-transaction-confirm')
      if (!(await confirm.isVisible())) await (await action('validate')(page)).tap()
      return confirm
    },
    question: 'validate-confirm-alert',
    answer: 'validate-confirm-ok',
    back: 'validate-confirm-cancel',
    isReady: true,
  },
  {
    name: 'pay salary',
    row: row({ ...JUNIOR, type: 'SALARY', status: 'PENDING', salaryMonth: '2026-11' }),
    launcher: action('salary'),
    question: 'pay-salary-dialog',
    answer: 'pay-salary-submit',
    back: 'pay-salary-cancel',
  },
  {
    name: 'settle',
    row: row({ ...JUNIOR, type: 'SENIOR_PENDING_PAYOUT', status: 'PENDING_PAYMENT' }),
    launcher: action('settle'),
    question: 'settle-senior-dialog',
    answer: 'settle-senior-submit',
    back: 'settle-senior-cancel',
  },
  {
    name: 'confirm payout',
    row: row({ ...JUNIOR, type: 'PAYOUT', status: 'PENDING_PAYMENT' }),
    launcher: action('confirm'),
    question: 'confirm-payout-dialog',
    answer: 'confirm-payout-submit',
    back: 'confirm-payout-cancel',
  },
  {
    name: 'delete',
    row: row({ ...JUNIOR, type: 'SALARY', status: 'PENDING', salaryMonth: '2026-11' }),
    launcher: fromMenu('delete'),
    question: 'delete-tx-reason-input',
    answer: 'delete-tx-confirm-button',
    back: 'delete-tx-cancel',
  },
]

for (const width of [320, 375])
  test.describe(`${width}, by touch`, () => {
    test.use({ viewport: { width, height: 720 }, hasTouch: true, isMobile: true })
    for (const q of QUESTIONS)
      test(`${q.name}: a double tap neither answers nor closes the question`, async ({ page }) => {
        const sent = await openFinance(page, q.row)
        const question = page.getByTestId(q.question)
        const answer = page.getByTestId(q.answer)
        const back = page.getByTestId(q.back)

        // Where the answer will stand.
        await (await q.launcher(page)).tap()
        await expect(question).toBeVisible()
        await page.waitForTimeout(700)
        const spots = [await middle(answer), await middle(back)]
        await back.tap()
        await expect(question).toHaveCount(0)

        for (const wait of [0, 100, 250, 450])
          for (const spot of spots) {
            const launcher = await q.launcher(page)
            await expect(launcher).toBeVisible()
            await page.waitForTimeout(400)
            const at = await middle(launcher)
            // Counted from the first press: on a busy machine its own length would make 450 ms over 500.
            const pressed = Date.now()
            await page.touchscreen.tap(...at)
            await page.waitForTimeout(Math.max(0, pressed + wait - Date.now()))
            await page.touchscreen.tap(...spot)
            await page.waitForTimeout(600)
            await expect(question, `${wait} ms`).toBeVisible()
            expect(sent.writes, `${wait} ms`).toBe(0)
            await expect(answer).not.toBeFocused()
            // A press of its own counts.
            await back.tap()
            await expect(question).toHaveCount(0)
          }
        if (!q.isReady) return
        await (await q.launcher(page)).tap()
        await page.waitForTimeout(600)
        await page.touchscreen.tap(...spots[0]!)
        await expect.poll(() => sent.writes).toBe(1)
      })
  })

const OWED = row({
  type: 'SENIOR_INCOME',
  status: 'VALIDATED',
  receiverId: USERS.senior.id,
  receiverName: USERS.senior.displayName,
  receiverLabel: null,
  projectId: '00000000-0000-4000-8000-0000000000aa',
  projectName: 'Orbit',
})

test.describe('375, by touch: the window that asks the company for a payout', () => {
  test.use({ viewport: { width: 375, height: 720 }, hasTouch: true, isMobile: true })
  for (const [from, launcher] of [
    ['the strip over the list', async (page: Page) => page.getByTestId('company-share-cta-button')],
    ['the row', action('initiate')],
  ] as const)
    test(`opened from ${from}: the second tap on its last button sends nothing`, async ({
      page,
    }) => {
      await openFinance(page, OWED, USERS.senior)
      let requests = 0
      await page.route(new RegExp(`${API_RE}/payout-requests$`), (r) => {
        if (r.request().method() === 'POST') requests += 1
        return r.abort()
      })
      const modal = page.getByTestId('company-share-payout-modal')
      const send = page.getByTestId('company-share-create-payout')
      await (await launcher(page)).tap()
      await expect(modal).toBeVisible()
      await page.waitForTimeout(700)
      const spot = await middle(send)
      await modal.getByTestId('dialog-close').tap()
      await expect(modal).toHaveCount(0)
      for (const wait of [100, 200, 300]) {
        const button = await launcher(page)
        await expect(button).toBeVisible()
        await page.waitForTimeout(400)
        await button.tap()
        await page.waitForTimeout(wait)
        await page.touchscreen.tap(...spot)
        await page.waitForTimeout(600)
        await expect(modal, `${wait} ms`).toBeVisible()
        expect(requests, `${wait} ms`).toBe(0)
        await modal.getByTestId('dialog-close').tap()
        await expect(modal).toHaveCount(0)
      }
      // A press of its own counts.
      await (await launcher(page)).tap()
      await page.waitForTimeout(600)
      await page.touchscreen.tap(...spot)
      await expect.poll(() => requests).toBe(1)
    })
})

for (const width of [1280, 1440])
  test.describe(`${width}, by mouse`, () => {
    test.use({ viewport: { width, height: 900 } })
    const press = async (page: Page, launcher: Locator, wait: number) => {
      // The dialog of the launcher is past its own first moments.
      await page.waitForTimeout(600)
      const at = await middle(launcher)
      await page.mouse.click(...at)
      if (wait) await page.waitForTimeout(wait)
      await page.mouse.click(...at)
      await page.waitForTimeout(600)
    }

    test('the change of an amount', async ({ page }) => {
      const { row: tx } = QUESTIONS[0]!
      const sent = await openFinance(page, tx)
      await page.getByTestId(/^tx-row-menu-/).click()
      await page.getByTestId(/^tx-row-admin-edit-/).click()
      await page.getByTestId('amount-currency-amount-input').fill('70')
      for (const wait of [0, 100, 250, 450]) {
        await press(page, page.getByTestId('admin-edit-save'), wait)
        await expect(page.getByTestId('edit-confirm-money'), `${wait} ms`).toBeVisible()
        await page.getByTestId('edit-confirm-money-back').click()
        await expect(page.getByTestId('edit-confirm-money')).toHaveCount(0)
      }
      expect(sent.writes).toBe(0)
    })

    test('a validation: neither the question nor the dialog under it closes', async ({ page }) => {
      const { row: tx } = QUESTIONS[1]!
      const sent = await openFinance(page, tx)
      await page.getByTestId(/^tx-row-menu-/).click()
      await page.getByTestId(/^tx-row-validate-/).click()
      for (const wait of [0, 100, 250, 450]) {
        await press(page, page.getByTestId('validate-transaction-confirm'), wait)
        await expect(page.getByTestId('validate-confirm-alert'), `${wait} ms`).toBeVisible()
        await page.getByTestId('validate-confirm-cancel').click()
        await expect(page.getByTestId('validate-confirm-alert')).toHaveCount(0)
        await expect(page.getByTestId('validate-transaction-dialog')).toBeVisible()
      }
      expect(sent.writes).toBe(0)
    })

    test('a held Enter does not answer', async ({ page }) => {
      const { row: tx } = QUESTIONS[1]!
      const sent = await openFinance(page, tx)
      await page.getByTestId(/^tx-row-menu-/).click()
      await page.getByTestId(/^tx-row-validate-/).click()
      await page.waitForTimeout(600)
      await page.getByTestId('validate-transaction-confirm').focus()
      for (let i = 0; i < 12; i++) {
        await page.keyboard.down('Enter')
        await page.waitForTimeout(80)
      }
      await page.keyboard.up('Enter')
      await expect(page.getByTestId('validate-confirm-alert')).toBeVisible()
      await expect(page.getByTestId('validate-confirm-cancel')).toBeFocused()
      expect(sent.writes).toBe(0)
      await page.keyboard.press('Enter')
      await expect(page.getByTestId('validate-confirm-alert')).toHaveCount(0)
    })

    test('«Сплатити компанії» of a SENIOR', async ({ page }) => {
      await openFinance(page, OWED, USERS.senior)
      const modal = page.getByTestId('company-share-payout-modal')
      for (const wait of [0, 200, 450]) {
        await press(page, page.getByRole('button', { name: 'Сплатити компанії' }).first(), wait)
        await expect(modal, `${wait} ms`).toBeVisible()
        await page.keyboard.press('Escape')
        await expect(modal).toHaveCount(0)
      }
    })
  })
