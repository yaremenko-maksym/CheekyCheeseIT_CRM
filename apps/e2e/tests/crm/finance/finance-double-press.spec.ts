/**
 * finance-double-press.spec.ts: a question about money opens under the finger that asked for it, so
 * the second tap of a double tap must neither answer nor close it. Only a browser hits a control by
 * its place. Mocked: no write reaches a server.
 */
import { test, expect, API_RE, USERS, mockAuthAs } from '../../fixtures'
import type { Locator, Page } from '@playwright/test'
import { jsonValid } from '../../fixtures/route-helpers'
import { pickKind } from '../../../fixtures/pick-kind'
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
/** A field marked as wrong in a window that is open. */
const refusedField = (page: Page) =>
  page
    .getByRole('dialog')
    .or(page.getByRole('alertdialog'))
    .locator('[aria-invalid="true"], [data-invalid="true"]')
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
            // Over 500 ms after the close: sooner, a press near the last one is its second tap.
            await page.waitForTimeout(600)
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
            await expect(refusedField(page), `${wait} ms`).toHaveCount(0)
            // A press of its own counts.
            await back.tap()
            await expect(question).toHaveCount(0)
          }
        if (!q.isReady) return
        await page.waitForTimeout(600)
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

/** Kept in the page: when the question appeared, when the last press began, what the answer heard. */
interface Seen {
  opened: number
  pressed: number
  heard: number
  focused: Element | null
}
const seenBy = (page: Page) =>
  page.evaluate(() => {
    const { opened, pressed, heard, focused } = (window as unknown as { seen: Seen }).seen
    return { delay: pressed - opened, heard, isFocusKept: document.activeElement === focused }
  })
/** Keeps `Seen` in the page for the question under this test id. */
const watch = (page: Page, question: string) =>
  page.addInitScript((id) => {
    const seen: Seen = { opened: 0, pressed: 0, heard: 0, focused: null }
    Object.assign(window, { seen })
    let isOpen = false
    new MutationObserver(() => {
      const now = document.querySelector(`[data-testid="${id}"]`) !== null
      if (now && !isOpen) seen.opened = performance.now()
      isOpen = now
    }).observe(document, { childList: true, subtree: true })
    addEventListener('pointerdown', (e) => (seen.pressed = e.timeStamp), true)
  }, question)

/** Waits for a moment of the question's own first second. */
const until = (page: Page, ms: number) =>
  page.evaluate(
    (after) =>
      new Promise((done) => {
        const { opened } = (window as unknown as { seen: Seen }).seen
        setTimeout(done, opened + after - performance.now())
      }),
    ms,
  )

const EARLY: Record<string, (page: Page, at: readonly [number, number]) => Promise<void>> = {
  'a quick tap beside the question': async (page) => {
    await until(page, 250)
    await page.touchscreen.tap(4, 4)
  },
  'a finger that came down early and is lifted late': async (page, [x, y]) => {
    const hand = await page.context().newCDPSession(page)
    await until(page, 380)
    await hand.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
    await until(page, 650)
    await hand.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  },
  'a quick tap that a busy page hears late': async (page, at) => {
    await until(page, 330)
    const busy = page.evaluate(() => {
      const { opened } = (window as unknown as { seen: Seen }).seen
      while (performance.now() < opened + 800);
    })
    await page.waitForTimeout(50)
    await Promise.all([busy, page.touchscreen.tap(...at)])
  },
}

test.describe('375, by touch: an early press presses nothing and leaves the focus', () => {
  test.use({ viewport: { width: 375, height: 720 }, hasTouch: true, isMobile: true })
  const windows: (Question & { user?: MockedUser; own?: string })[] = [
    ...QUESTIONS,
    {
      ...QUESTIONS.find(({ name }) => name === 'pay salary')!,
      name: 'pay salary, a field takes the focus itself',
      own: '[data-testid="pay-salary-dialog"] [data-testid="amount-currency-amount-input"]',
    },
    {
      name: 'payout request',
      row: OWED,
      user: USERS.senior,
      launcher: async (page) => page.getByTestId('company-share-cta-button'),
      question: 'company-share-payout-modal',
      answer: 'company-share-create-payout',
      back: 'dialog-close',
    },
  ]
  for (const q of windows)
    test(q.name, async ({ page }) => {
      await watch(page, q.question)
      // What `autoFocus` does: the field has the focus as soon as the box is in the page.
      if (q.own)
        await page.addInitScript((field) => {
          const append = Node.prototype.appendChild
          Node.prototype.appendChild = function <T extends Node>(node: T): T {
            const added = append.call(this, node) as T
            const input = document.querySelector<HTMLElement>(field)
            if (input && node.contains(input)) input.focus()
            return added
          }
        }, q.own)
      const sent = await openFinance(page, q.row, q.user)
      await page.route(new RegExp(`${API_RE}/payout-requests$`), (r) => {
        if (r.request().method() === 'POST') sent.writes += 1
        return r.abort()
      })
      const question = page.getByTestId(q.question)
      // An answer that waits for a choice hears nothing: the way back is pressed instead.
      const answer = page.getByTestId(q.name === 'confirm payout' ? q.back : q.answer)

      for (const [what, press] of Object.entries(EARLY))
        // A slow machine may press too late; that says nothing about the question, so again.
        await expect(async () => {
          if ((await question.count()) > 0) await page.getByTestId(q.back).tap()
          await expect(question).toHaveCount(0)
          const launcher = await q.launcher(page)
          await expect(launcher).toBeVisible()
          await page.waitForTimeout(600)
          await launcher.tap()
          await question.waitFor()
          // Its answer is off until there is a reason.
          if (q.name === 'delete') await question.fill('помилка')
          await expect(answer).toBeEnabled()
          await answer.evaluate(async (el) => {
            const { seen } = window as unknown as { seen: Seen }
            // The box shows a moment before it takes the focus.
            const box = el.closest('[role="dialog"], [role="alertdialog"]')
            while (!box?.contains(document.activeElement)) await new Promise(requestAnimationFrame)
            seen.heard = 0
            seen.focused = document.activeElement
            el.addEventListener('click', () => (seen.heard += 1))
          })
          await expect(page.locator(q.own ?? ':focus')).toBeFocused()
          await press(page, await middle(answer))
          await page.waitForTimeout(300)
          const seen = await seenBy(page)
          expect(seen.delay, 'pressed in time').toBeLessThan(500)
          expect.soft(await question.count(), `${what}: the question`).toBe(1)
          expect.soft(seen.heard, `${what}: the answer`).toBe(0)
          expect.soft(seen.isFocusKept, `${what}: the focus`).toBe(true)
          expect.soft(sent.writes, `${what}: requests`).toBe(0)
        }).toPass({ timeout: 20_000 })

      // A press of its own counts.
      await page.touchscreen.tap(...(await middle(answer)))
      await expect.poll(async () => (await seenBy(page)).heard).toBe(1)
    })

  test('closed with Escape at once, the next tap on the page works, once', async ({ page }) => {
    const q = QUESTIONS.find(({ name }) => name === 'pay salary')!
    await watch(page, q.question)
    await openFinance(page, q.row)
    const question = page.getByTestId(q.question)
    const create = page.getByTestId('finance-create-transaction-button')
    await create.evaluate((el) => {
      const { seen } = window as unknown as { seen: Seen }
      el.addEventListener('click', () => (seen.heard += 1))
    })
    const at = await middle(create)
    const launcher = await q.launcher(page)
    await page.waitForTimeout(600)
    await launcher.tap()
    await question.waitFor()
    await until(page, 100)
    await page.keyboard.press('Escape')
    await expect(question).toHaveCount(0)
    // The shade behind it is still leaving.
    await until(page, 330)
    await page.touchscreen.tap(...at)
    await expect(page.getByTestId('create-transaction-dialog')).toBeVisible()
    const { delay, heard } = await seenBy(page)
    expect(delay, 'pressed in time').toBeLessThan(490)
    expect(heard).toBe(1)
  })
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

test.describe('375, by touch: the second tap does not reach the page under a window', () => {
  test.use({ viewport: { width: 375, height: 720 }, hasTouch: true, isMobile: true })
  // One income only: with more of them the window goes on to the next one.
  const rows = Array.from({ length: 12 }, (_, i) =>
    row({
      ...JUNIOR,
      id: `00000000-0000-4000-8000-0000000000${10 + i}`,
      status: 'PENDING',
      senderId: null,
      ...(i === 2 ? { type: 'SENIOR_INCOME' } : { type: 'SALARY', salaryMonth: '2026-11' }),
    }),
  )
  const isAlone = async (page: Page, what: string) => {
    await expect(page.getByTestId('transaction-detail-page'), what).toHaveCount(0)
    expect(new URL(page.url()).pathname, what).toBe('/finance')
    expect(new URL(page.url()).searchParams.get('tx'), what).toBeNull()
  }
  /** Moves the row aside and gives the tile under it. */
  const tileOf = async (page: Page, at: number, key = 'validate') => {
    const line = page.getByTestId('swipe-row').nth(at)
    const { x, y, width, height } = (await line.boundingBox())!
    const hand = await page.context().newCDPSession(page)
    const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', left?: number) =>
      hand.send('Input.dispatchTouchEvent', {
        type,
        touchPoints: left === undefined ? [] : [{ x: left, y: y + height / 2 }],
      })
    await send('touchStart', x + width - 40)
    for (const by of [80, 140, 200, 260]) await send('touchMove', x + width - 40 - by)
    await send('touchEnd')
    await expect(line).toHaveAttribute('data-open', 'true')
    await page.waitForTimeout(300)
    return line.getByTestId(`swipe-tile-${key}`)
  }
  const openRows = async (page: Page) => {
    await openFinance(page, rows[0]!)
    await page.route(new RegExp(`${API_RE}/transactions(\\?.*)?$`), (r) =>
      jsonValid(r, transactionSchema.array(), rows),
    )
    await page.route(new RegExp(`${API_RE}/transactions/[^/]+/validate$`), (r) =>
      jsonValid(r, transactionSchema, { ...rows[2]!, status: 'VALIDATED', updatedAt: NOW }),
    )
    await page.reload()
    await expect(page.getByTestId('swipe-row')).toHaveCount(rows.length)
  }

  test('a double tap on a tile leaves its window open', async ({ page }) => {
    await openRows(page)
    const dialog = page.getByTestId('validate-transaction-dialog')
    for (const wait of [0, 60, 120, 200, 300, 450]) {
      const at = await middle(await tileOf(page, 2))
      const pressed = Date.now()
      await page.touchscreen.tap(...at)
      await page.waitForTimeout(Math.max(0, pressed + wait - Date.now()))
      await page.touchscreen.tap(...at)
      await page.waitForTimeout(600)
      await expect(dialog, `${wait} ms`).toBeVisible()
      await isAlone(page, `${wait} ms`)
      await page.getByTestId('validate-transaction-cancel').tap()
      await expect(dialog).toHaveCount(0)
    }
  })

  for (const width of [375, 768])
    test(`${width}: a double tap on the tile of the edit leaves its form open`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 720 })
      await openRows(page)
      const save = page.getByTestId('admin-edit-save')
      for (const wait of [0, 60, 120, 200, 300, 450]) {
        const at = await middle(await tileOf(page, 2, 'edit'))
        const pressed = Date.now()
        await page.touchscreen.tap(...at)
        await page.waitForTimeout(Math.max(0, pressed + wait - Date.now()))
        await page.touchscreen.tap(...at)
        await page.waitForTimeout(600)
        await expect(save, `${wait} ms`).toBeVisible()
        await isAlone(page, `${wait} ms`)
        // A press of its own beside the form closes it.
        await page.touchscreen.tap(4, 4)
        await expect(save).toHaveCount(0)
        await page.waitForTimeout(300)
      }
    })

  test('Enter held on the last button of a write opens nothing after it', async ({ page }) => {
    await openRows(page)
    for (let round = 0; round < 4; round++) {
      await (await tileOf(page, 2)).tap()
      await page.waitForTimeout(600)
      await page.getByTestId('validate-transaction-confirm').tap()
      await page.waitForTimeout(600)
      await page.getByTestId('validate-confirm-ok').focus()
      for (let i = 0; i < 40; i++) {
        await page.keyboard.down('Enter')
        await page.waitForTimeout(40)
      }
      await page.keyboard.up('Enter')
      await expect(page.getByTestId('validate-transaction-dialog')).toHaveCount(0)
      await page.waitForTimeout(400)
      await expect(page.getByRole('dialog'), `round ${round}`).toHaveCount(0)
      await isAlone(page, `round ${round}`)
      await page.reload()
      await expect(page.getByTestId('swipe-row')).toHaveCount(rows.length)
    }
    // Pressed anew, it works.
    await page.getByTestId('finance-list-row').getByRole('button').first().focus()
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('transaction-detail-page')).toBeVisible()
  })

  test('a double tap on the last button of a write opens no other row', async ({ page }) => {
    await openRows(page)
    const ok = page.getByTestId('validate-confirm-ok')
    for (const wait of [0, 60, 120, 200, 300, 450]) {
      await (await tileOf(page, 2)).tap()
      await page.waitForTimeout(600)
      await page.getByTestId('validate-transaction-confirm').tap()
      await expect(ok).toBeVisible()
      await page.waitForTimeout(600)
      const at = await middle(ok)
      const pressed = Date.now()
      await page.touchscreen.tap(...at)
      await page.waitForTimeout(Math.max(0, pressed + wait - Date.now()))
      await page.touchscreen.tap(...at)
      await expect(page.getByTestId('validate-transaction-dialog')).toHaveCount(0)
      await page.waitForTimeout(600)
      await isAlone(page, `${wait} ms`)
    }
    // A press of its own counts.
    await page.getByTestId('finance-list-row').getByRole('button').first().tap()
    await expect(page.getByTestId('transaction-detail-page')).toBeVisible()
  })

  test('a double tap on the save of an edit that gets no answer opens nothing behind it', async ({
    page,
  }) => {
    await openRows(page)
    let requests = 0
    await page.route(new RegExp(`${API_RE}/transactions/[^/]+/admin-edit$`), async (r) => {
      requests += 1
      await new Promise((done) => setTimeout(done, 40))
      return r.abort()
    })
    const save = page.getByTestId('admin-edit-save')
    for (const wait of [250, 320, 400]) {
      requests = 0
      await (await tileOf(page, 0, 'edit')).tap()
      await page.locator('#edit-notes').fill(`Новий опис ${wait}`)
      await page.waitForTimeout(600)
      const at = await middle(save)
      const pressed = Date.now()
      await page.touchscreen.tap(...at)
      await page.waitForTimeout(Math.max(0, pressed + wait - Date.now()))
      await page.touchscreen.tap(...at)
      await page.waitForTimeout(600)
      await expect(page.getByRole('dialog'), `${wait} ms`).toHaveCount(0)
      await isAlone(page, `${wait} ms`)
      expect(requests, `${wait} ms`).toBe(1)
      // No mark of this round in the next one.
      await page.evaluate(() => localStorage.clear())
      await page.reload()
      await expect(page.getByTestId('swipe-row')).toHaveCount(rows.length)
    }
  })

  for (const way of ['validate-transaction-cancel', 'dialog-close'])
    test(`a double tap on ${way} presses nothing behind the window`, async ({ page }) => {
      await openRows(page)
      const leave = page.getByTestId('validate-transaction-dialog').getByTestId(way)
      for (const wait of [60, 150, 250, 350, 450]) {
        await (await tileOf(page, 2)).tap()
        await expect(leave).toBeVisible()
        await page.waitForTimeout(600)
        const at = await middle(leave)
        const pressed = Date.now()
        await page.touchscreen.tap(...at)
        await page.waitForTimeout(Math.max(0, pressed + wait - Date.now()))
        await page.touchscreen.tap(...at)
        await page.waitForTimeout(600)
        await expect(page.getByRole('dialog'), `${wait} ms`).toHaveCount(0)
        await isAlone(page, `${wait} ms`)
      }
    })

  test('a slow double tap on the save button of a new transaction opens nothing behind it', async ({
    page,
  }) => {
    await openRows(page)
    let requests = 0
    await page.route(new RegExp(`${API_RE}/transactions/expense$`), async (r) => {
      requests += 1
      await new Promise((done) => setTimeout(done, 1500))
      return jsonValid(r, transactionSchema, row({ amount: '70.00' }), 201)
    })
    const sheet = page.getByTestId('create-transaction-dialog')
    const create = page.getByTestId('finance-create-transaction-button')
    for (const wait of [320, 380, 440]) {
      requests = 0
      await page.reload()
      await expect(page.getByTestId('swipe-row')).toHaveCount(rows.length)
      await create.tap()
      await pickKind(sheet, 'expense')
      await sheet.getByTestId('amount-currency-amount-input').fill('70')
      await sheet.getByTestId('create-transaction-expense-category-input').fill('Хостинг')
      await sheet.getByTestId('receipt-input-mode-url').tap()
      await sheet
        .getByTestId('receipt-input-url-field')
        .fill('https://drive.example.com/receipt.pdf')
      await page.waitForTimeout(600)
      const at = await middle(sheet.getByTestId('create-transaction-submit'))
      const answer = page.waitForResponse((a) => a.url().endsWith('/transactions/expense'))
      const pressed = Date.now()
      await page.touchscreen.tap(...at)
      await page.waitForTimeout(Math.max(0, pressed + wait - Date.now()))
      await page.touchscreen.tap(...at)
      await page.waitForTimeout(600)
      await expect(sheet, `${wait} ms`).toHaveCount(0)
      await isAlone(page, `${wait} ms`)
      expect(requests, `${wait} ms`).toBe(1)
      // Only the answer ends the draft: a page left before it asks about the transaction first.
      await (await answer).finished()
      await expect(page.getByTestId('floating-stack')).toContainText('70,00')
    }
    // A press of its own counts.
    await create.tap()
    await expect(sheet).toBeVisible()
  })

  /** Saves an edit of the second row, which leaves «Скасувати» in the corner, and counts the edits. */
  const editFirst = async (page: Page) => {
    const patches: unknown[] = []
    let edited: Omit<(typeof rows)[number], 'notes'> & { notes: string | null } = rows[1]!
    await page.route(new RegExp(`${API_RE}/transactions/${edited.id}/admin-edit$`), (r) => {
      const sent = r.request().postDataJSON() as { notes: string | null }
      patches.push(sent)
      edited = { ...edited, notes: sent.notes, updatedAt: new Date().toISOString() }
      return jsonValid(r, transactionSchema, edited)
    })
    await page.route(new RegExp(`${API_RE}/transactions/${edited.id}$`), (r) =>
      jsonValid(r, transactionSchema, edited),
    )
    // An open dialog hides the message from assistive technology, not from a finger.
    const undo = page
      .getByTestId('floating-stack')
      .getByRole('button', { name: 'Скасувати', includeHidden: true })
    return {
      patches,
      undo,
      /** Puts the button of the message exactly here, wherever the newer messages have moved it. */
      bring: (at: readonly [number, number]) =>
        undo.evaluate((el, [x, y]) => {
          const stack = el.closest<HTMLElement>('[data-testid="floating-stack"]')!
          const { left, top, width, height } = el.getBoundingClientRect()
          stack.style.transform = `translate(${x - left - width / 2}px, ${y - top - height / 2}px)`
        }, at),
      putBack: () => page.getByTestId('floating-stack').evaluate((el) => (el.style.transform = '')),
      save: async (notes: string) => {
        patches.length = 0
        // No messages of the round before.
        await page.reload()
        await expect(page.getByTestId('swipe-row')).toHaveCount(rows.length)
        await page.getByTestId('finance-list-row').getByRole('button').nth(1).tap()
        const edit = page.getByTestId('row-action-edit')
        await expect(page.getByTestId('transaction-detail-page')).toBeVisible()
        if (!(await edit.isVisible())) await page.getByTestId('row-action-more').tap()
        await page.waitForTimeout(600)
        await edit.tap()
        await page.locator('#edit-notes').fill(notes)
        await page.getByTestId('admin-edit-save').tap()
        await expect(undo).toBeVisible()
        await expect(page.getByTestId('transaction-detail-page')).toHaveCount(0)
        await page.waitForTimeout(600)
      },
    }
  }

  test('a double tap on the last button of a write does not undo an older save', async ({
    page,
  }) => {
    await openRows(page)
    const { patches, undo, bring, putBack, save } = await editFirst(page)
    const ok = page.getByTestId('validate-confirm-ok')
    for (const wait of [0, 120, 300]) {
      await save(`Новий опис ${wait}`)
      await (await tileOf(page, 2)).tap()
      await page.waitForTimeout(600)
      await page.getByTestId('validate-transaction-confirm').tap()
      await expect(ok).toBeVisible()
      await page.waitForTimeout(600)
      const at = await middle(ok)
      const pressed = Date.now()
      await page.touchscreen.tap(...at)
      // Now the message stands exactly under the finger; before, it would take the first tap.
      await bring(at)
      await expect(page.getByTestId('validate-transaction-dialog')).toHaveCount(0)
      await page.waitForTimeout(Math.max(0, pressed + wait - Date.now()))
      await page.touchscreen.tap(...at)
      await page.waitForTimeout(600)
      expect(patches, `${wait} ms`).toHaveLength(1)
      await putBack()
      // A press of its own counts.
      await undo.tap()
      await expect.poll(() => patches.length, `${wait} ms`).toBe(2)
    }
  })

  test('a double tap on the save button of a new transaction does not undo an older save', async ({
    page,
  }) => {
    await openRows(page)
    let requests = 0
    await page.route(new RegExp(`${API_RE}/transactions/expense$`), async (r) => {
      requests += 1
      await new Promise((done) => setTimeout(done, 1500))
      return jsonValid(r, transactionSchema, row({ amount: '70.00' }), 201)
    })
    const { patches, undo, bring, putBack, save } = await editFirst(page)
    const sheet = page.getByTestId('create-transaction-dialog')
    for (const wait of [150, 300, 420]) {
      requests = 0
      await save(`Новий опис ${wait}`)
      await page.getByTestId('finance-create-transaction-button').tap()
      await pickKind(sheet, 'expense')
      await sheet.getByTestId('amount-currency-amount-input').fill('70')
      await sheet.getByTestId('create-transaction-expense-category-input').fill('Хостинг')
      await sheet.getByTestId('receipt-input-mode-url').tap()
      await sheet
        .getByTestId('receipt-input-url-field')
        .fill('https://drive.example.com/receipt.pdf')
      const at = await middle(sheet.getByTestId('create-transaction-submit'))
      const answer = page.waitForResponse((a) => a.url().endsWith('/transactions/expense'))
      const pressed = Date.now()
      await page.touchscreen.tap(...at)
      await expect(page.getByTestId('money-pill')).toBeVisible()
      await bring(at)
      await page.waitForTimeout(Math.max(0, pressed + wait - Date.now()))
      await page.touchscreen.tap(...at)
      await page.waitForTimeout(600)
      expect(patches, `${wait} ms`).toHaveLength(1)
      expect(requests, `${wait} ms`).toBe(1)
      await putBack()
      // A press of its own counts.
      await undo.tap()
      await expect.poll(() => patches.length, `${wait} ms`).toBe(2)
      // Only the answer ends the draft: a page left before it asks about the transaction first.
      await (await answer).finished()
      await expect(page.getByTestId('floating-stack')).toContainText('70,00')
    }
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
