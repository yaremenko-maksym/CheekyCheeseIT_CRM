/**
 * salary-required.spec.ts — a monthly salary is required for every JUNIOR and HR (owner decision).
 *
 * The create-user form marks the salary required for a JUNIOR / HR and refuses a submit without
 * one client-side, with the same message the API returns (`MONTHLY_SALARY_REQUIRED`). Mock-based:
 * the server-side refusal is proven by the API unit and real-DB specs, not here.
 *
 * The edit case at the end runs on the REAL stack (`loginViaApi`): it is about which salary is stored
 * after two people edited one user. Scratch database only, never `crm_db`.
 */

import {
  test,
  expect,
  API_RE,
  REAL_API_BASE,
  SEED_ADMIN_EMAIL,
  VALID_USDT_WALLET,
  loginViaApi,
} from './fixtures'
import { loadMessages, assertInCatalog } from '../fixtures/catalog'

const REQUIRED = 'Вкажіть місячну зарплату більше нуля для джуніора та HR'

function isCreateUserPost(url: string, method: string) {
  return (
    method === 'POST' &&
    new RegExp(`${API_RE}/users$`).test(url.split('?')[0] ?? '') &&
    !url.includes('/users/drops')
  )
}

test.describe('Create user — monthly salary required for JUNIOR / HR', () => {
  test('a JUNIOR without a salary is refused in the form; with one it is created', async ({
    asAdmin: page,
  }) => {
    const uk = await loadMessages('uk')
    const posts: Record<string, unknown>[] = []
    page.on('request', (req) => {
      if (isCreateUserPost(req.url(), req.method())) {
        posts.push(JSON.parse(req.postData() ?? '{}') as Record<string, unknown>)
      }
    })

    await page.goto('/users')
    // A click before the list renders is lost and the dialog never opens.
    await expect(page.getByTestId('users-list')).toBeVisible()
    await page.getByTestId('users-create-button').click()
    const dialog = page.getByTestId('user-dialog')

    // The admin create form defaults to JUNIOR.
    await page.getByPlaceholder('user@cheekycheese.dev').fill('junior-salary@cheekycheese.dev')
    await page.getByTestId('user-dialog-name').fill('Salary Junior')
    await page.getByTestId('user-dialog-legal-full-name').fill('Джуніор Тестовий Іванович')
    // Everything else a JUNIOR needs, so the salary is the only thing missing.
    await page.getByTestId('user-dialog-registration-address').fill('м. Київ, вул. Хрещатик, 1')
    await page.getByTestId('user-dialog-bank-recipient').fill('Джуніор Тестовий Іванович')
    await page.getByTestId('user-dialog-bank-iban').fill('UA213223130000026007233566001')
    await page.getByTestId('user-dialog-bank-rnokpp').fill('1234567890')

    // `Field required` renders a `*` inside the label.
    const salaryLabel = dialog
      .locator('label')
      .filter({ hasText: assertInCatalog(uk, 'Місячна зарплата') })
    await expect(salaryLabel).toHaveText(/\*$/)

    await page.getByTestId('wizard-next-btn').click()
    const error = dialog.getByTestId('user-monthly-salary-error')
    await expect(error).toHaveText(assertInCatalog(uk, REQUIRED))
    expect(posts).toHaveLength(0)

    await dialog.getByTestId('amount-currency-amount-input').fill('900')
    await expect(error).toHaveCount(0)
    await page.getByTestId('wizard-next-btn').click()

    await expect.poll(() => posts.length).toBe(1)
    expect(posts[0]).toMatchObject({ role: 'JUNIOR', email: 'junior-salary@cheekycheese.dev' })
    expect(Number(posts[0]?.['monthlySalary'])).toBeGreaterThan(0)
  })
})

test.describe('Edit user — an untouched salary stays off the wire', () => {
  test('a salary saved elsewhere while the form is open survives a name-only save', async ({
    page,
  }) => {
    await loginViaApi(page, SEED_ADMIN_EMAIL)
    const suffix = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`
    const users = `${REAL_API_BASE}/api/users`
    const created = await page.request.post(users, {
      data: {
        email: `e2e.salary.${suffix}@cheekycheese.dev`,
        displayName: `Salary Edit ${suffix}`,
        legalFullName: 'Джуніор Тестовий Іванович',
        role: 'JUNIOR',
        monthlySalary: 1000,
        salaryCurrency: 'USD',
        paymentMethod: 'USDT_ERC20',
        walletUsdtErc20: VALID_USDT_WALLET,
      },
    })
    expect(created.status(), await created.text()).toBe(201)
    const { id } = (await created.json()) as { id: string }

    try {
      await page.goto('/users')
      await page.getByTestId(`user-row-edit-${id}`).click()
      const dialog = page.getByTestId('user-dialog')
      await expect(dialog.getByTestId('amount-currency-amount-input')).toHaveValue(/^1000/)

      const elsewhere = await page.request.patch(`${users}/${id}`, {
        data: { monthlySalary: 1200, salaryCurrency: 'USD' },
      })
      expect(elsewhere.status(), await elsewhere.text()).toBe(200)

      await dialog.getByTestId('user-dialog-name').fill(`Renamed ${suffix}`)
      await dialog.getByTestId('user-dialog-submit').click()
      await expect(dialog).toHaveCount(0)

      const stored = await page.request.get(`${users}/${id}`)
      const { user } = (await stored.json()) as {
        user: { displayName: string; monthlySalary: string }
      }
      expect(user.displayName).toBe(`Renamed ${suffix}`)
      expect(Number(user.monthlySalary)).toBe(1200)
    } finally {
      const archived = await page.request.delete(`${users}/${id}`)
      expect(archived.status(), 'cleanup: archive the created junior').toBeLessThan(400)
    }
  })
})
