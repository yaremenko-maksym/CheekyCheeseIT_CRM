/**
 * transaction-draft.spec.ts (Task 1.3, slice 1b): one press of «Зберегти» books one row, whatever
 * happens to the answer.
 *
 * Everything runs against the real API, so the rows counted are rows of the database. The answer is
 * lost after the server wrote the row (`route.fetch()`, then `abort()`): the one case where the
 * client cannot know the outcome.
 */
import {
  test,
  expect,
  API_RE,
  REAL_API_BASE,
  SEED_ADMIN_EMAIL,
  SEED_EMAILS,
  VALID_USDT_WALLET,
  cleanupDropViaAPI,
  createDropProjectViaAPI,
  createDropViaAPI,
  listTransactionsByProjectViaAPI,
  loginViaApi,
  onboardDropViaAPI,
} from '../../fixtures'
import type { Page } from '@playwright/test'
import { assertInCatalog, loadMessages } from '../../../fixtures/catalog'
import { pickKind } from '../../../fixtures/pick-kind'

const DROP_INCOME_ROUTE = new RegExp(`${API_RE}/transactions/drop-income$`)
const PAYOUT_ROUTE = new RegExp(`${API_RE}/transactions/manager-payout$`)
const sheet = (page: Page) => page.getByTestId('create-transaction-dialog')
const submit = (page: Page) => sheet(page).getByTestId('create-transaction-submit')

/** The first POST reaches the server and its answer never comes back; the next ones pass. */
async function loseFirstAnswer(page: Page, url = DROP_INCOME_ROUTE): Promise<{ keys: string[] }> {
  const seen: { keys: string[] } = { keys: [] }
  await page.route(url, async (route) => {
    if (route.request().method() !== 'POST') return route.fallback()
    const { idempotencyKey } = route.request().postDataJSON() as { idempotencyKey: string }
    seen.keys.push(idempotencyKey)
    if (seen.keys.length > 1) return route.continue()
    const answer = await route.fetch()
    expect(answer.ok()).toBe(true)
    return route.abort('connectionreset')
  })
  return seen
}

async function fillIncome(page: Page, project: string) {
  await page.getByTestId('drop-register-income-btn').click()
  await expect(sheet(page)).toBeVisible()
  await sheet(page).getByTestId('create-transaction-project-trigger').click()
  await page.getByRole('option', { name: project }).click()
  await sheet(page).getByTestId('amount-currency-amount-input').fill('750')
  await sheet(page).getByTestId('receipt-input-mode-url').click()
  await sheet(page)
    .getByTestId('receipt-input-url-field')
    .fill('https://drive.example.com/receipt.pdf')
}

test.describe('an income with an idempotency key, on the real API', () => {
  let dropId = ''
  let projectId = ''
  let project = ''

  test.beforeEach(async ({ page }) => {
    const suffix = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`
    project = `Draft Project ${suffix}`
    const email = `drop-draft-${suffix}@cheekycheese.dev`
    await loginViaApi(page, SEED_ADMIN_EMAIL)
    dropId = (await createDropViaAPI(page, { email, displayName: `Drop Draft ${suffix}` })).dropId
    await onboardDropViaAPI(page, { dropId, dropEmail: email })
    await loginViaApi(page, SEED_ADMIN_EMAIL)
    projectId = (
      await createDropProjectViaAPI(page, {
        dropId,
        seniorEmail: SEED_EMAILS.seniorA,
        name: project,
      })
    ).projectId
    await loginViaApi(page, email)
    await page.goto('/finance')
  })
  test.afterEach(async ({ page }) => {
    await page.unrouteAll({ behavior: 'ignoreErrors' })
    await loginViaApi(page, SEED_ADMIN_EMAIL)
    await cleanupDropViaAPI(page, dropId)
  })

  const booked = async (page: Page) =>
    (await listTransactionsByProjectViaAPI(page, projectId)).filter((t) => t.type === 'DROP_INCOME')
      .length
  const waiting = (page: Page) => page.getByTestId('draft-row')

  test('a lost answer, then «Надіслати ще раз»: one row', async ({ page }) => {
    const uk = await loadMessages('uk')
    const seen = await loseFirstAnswer(page)
    await fillIncome(page, project)
    await submit(page).click()
    await expect(sheet(page)).toBeHidden()
    await expect(waiting(page)).toHaveAttribute('data-phase', 'unknown')

    await waiting(page).click()
    // What was sent is a record: nothing in it can be edited.
    await expect(sheet(page).getByRole('textbox')).toHaveCount(0)
    await expect(submit(page)).toContainText(assertInCatalog(uk, 'Надіслати ще раз'))
    const answer = page.waitForResponse(
      (r) => r.request().method() === 'POST' && r.url().endsWith('/transactions/drop-income'),
    )
    await submit(page).click()
    expect((await answer).ok()).toBe(true)
    await expect(sheet(page)).toBeHidden()
    await expect(waiting(page)).toHaveCount(0)

    expect(seen.keys).toHaveLength(2)
    expect(seen.keys[1]).toBe(seen.keys[0])
    expect(await booked(page)).toBe(1)
  })

  test('a lost answer, then a new identical income: two rows', async ({ page }) => {
    const seen = await loseFirstAnswer(page)
    await fillIncome(page, project)
    await submit(page).click()
    await expect(waiting(page)).toHaveAttribute('data-phase', 'unknown')

    await fillIncome(page, project)
    const answer = page.waitForResponse(
      (r) => r.request().method() === 'POST' && r.url().endsWith('/transactions/drop-income'),
    )
    await submit(page).click()
    expect((await answer).ok()).toBe(true)

    expect(new Set(seen.keys).size).toBe(2)
    expect(await booked(page)).toBe(2)
    // The first one is still unknown, and only the person can settle it.
    await expect(waiting(page)).toHaveCount(1)
  })

  test('a double click: one request, one row', async ({ page }) => {
    let posts = 0
    page.on('request', (r) => {
      if (r.method() === 'POST' && r.url().endsWith('/transactions/drop-income')) posts += 1
    })
    await fillIncome(page, project)
    const answer = page.waitForResponse(
      (r) => r.request().method() === 'POST' && r.url().endsWith('/transactions/drop-income'),
    )
    await submit(page).dblclick()
    expect((await answer).ok()).toBe(true)
    await expect(sheet(page)).toBeHidden()
    expect(posts).toBe(1)
    expect(await booked(page)).toBe(1)
  })

  test('an income on its way waits in his list, then the booked row takes its place', async ({
    page,
  }) => {
    let release = () => {}
    const held = new Promise<void>((resolve) => (release = resolve))
    await page.route(DROP_INCOME_ROUTE, async (route) => {
      await held
      return route.continue()
    })
    await fillIncome(page, project)
    await submit(page).click()
    await expect(sheet(page)).toBeHidden()

    const row = page.getByTestId('drop-income-waiting')
    await expect(row).toHaveCount(1)
    await expect(row).toContainText('750')

    release()
    await expect(row).toHaveCount(0)
    await expect(page.locator('[data-testid^="drop-income-row-"]')).toHaveCount(1)
    expect(await booked(page)).toBe(1)
  })

  test('a page closed before the answer: the warning finds the booked income past the filters', async ({
    page,
  }) => {
    const uk = await loadMessages('uk')
    let reached = () => {}
    const written = new Promise<void>((resolve) => (reached = resolve))
    await page.route(DROP_INCOME_ROUTE, async (route) => {
      // The server writes the row; the page is gone before it hears about it.
      expect((await route.fetch()).ok()).toBe(true)
      reached()
    })
    await fillIncome(page, project)
    await submit(page).click()
    await written

    await page.goto('/finance?income=paid')
    const alert = page.getByRole('alertdialog')
    await alert.getByRole('button', { name: assertInCatalog(uk, 'Оновити список') }).click()
    await expect(page.getByTestId('check-list-row').first()).toHaveAttribute('data-tag', 'similar')
    expect(await booked(page)).toBe(1)
  })

  test('another tab closed before the answer: this one warns when the person is back', async ({
    page,
    context,
  }) => {
    const other = await context.newPage()
    await other.goto('/finance')
    let reached = () => {}
    const written = new Promise<void>((resolve) => (reached = resolve))
    await other.route(DROP_INCOME_ROUTE, async (route) => {
      expect((await route.fetch()).ok()).toBe(true)
      reached()
    })
    await fillIncome(other, project)
    await submit(other).click()
    await written
    const back = () => page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await back()
    // The other tab still waits for its answer: nothing is lost yet.
    await expect(page.getByRole('alertdialog')).toHaveCount(0)

    await other.close()
    await expect(async () => {
      await back()
      await expect(page.getByRole('alertdialog')).toBeVisible({ timeout: 1000 })
    }).toPass()
    expect(await booked(page)).toBe(1)
  })
})

test.describe('a manager payout, on the real API', () => {
  let managerId = ''
  let name = ''

  test.beforeEach(async ({ page }) => {
    const suffix = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`
    name = `Draft Manager ${suffix}`
    await loginViaApi(page, SEED_ADMIN_EMAIL)
    const res = await page.request.post(`${REAL_API_BASE}/api/users`, {
      data: {
        email: `manager-draft-${suffix}@cheekycheese.dev`,
        displayName: name,
        role: 'MANAGER',
        paymentMethod: 'USDT_ERC20',
        walletUsdtErc20: VALID_USDT_WALLET,
        managerSharePercent: 10,
      },
    })
    expect(res.status(), await res.text()).toBe(201)
    managerId = ((await res.json()) as { id: string }).id
    await page.goto('/finance')
  })
  test.afterEach(async ({ page }) => {
    await page.unrouteAll({ behavior: 'ignoreErrors' })
    const res = await page.request.delete(`${REAL_API_BASE}/api/users/${managerId}`)
    expect(res.status(), 'cleanup: archive the created manager').toBeLessThan(400)
  })

  test('a lost answer, then «Надіслати ще раз»: the same key, one row', async ({ page }) => {
    const seen = await loseFirstAnswer(page, PAYOUT_ROUTE)
    await page.getByTestId('finance-create-transaction-button').click()
    await pickKind(sheet(page), 'manager_payout')
    await sheet(page).getByTestId('manager-payout-receiver-trigger').click()
    await page.getByRole('option', { name }).click()
    await sheet(page).getByTestId('amount-currency-amount-input').fill('25')
    await sheet(page).getByTestId('receipt-input-mode-url').click()
    await sheet(page)
      .getByTestId('receipt-input-url-field')
      .fill('https://drive.example.com/receipt.pdf')
    await submit(page).click()

    // It closes at once like every other create, and its outcome waits in the list.
    await expect(sheet(page)).toBeHidden()
    const waiting = page.getByTestId('draft-row')
    await expect(waiting).toHaveAttribute('data-phase', 'unknown')

    await waiting.click()
    const answer = page.waitForResponse(
      (r) => r.request().method() === 'POST' && PAYOUT_ROUTE.test(r.url()),
    )
    await submit(page).click()
    expect((await answer).ok()).toBe(true)
    await expect(waiting).toHaveCount(0)

    expect(seen.keys).toHaveLength(2)
    expect(seen.keys[1]).toBe(seen.keys[0])
    const res = await page.request.get(`${REAL_API_BASE}/api/transactions`)
    const rows = (await res.json()) as Array<{ type: string; receiverId: string | null }>
    expect(rows.filter((r) => r.receiverId === managerId).map((r) => r.type)).toEqual([
      'MANAGER_PAYOUT',
    ])
  })
})
