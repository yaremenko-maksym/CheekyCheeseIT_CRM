/**
 * salary-required.spec.ts — a monthly salary is required for every JUNIOR and HR (owner decision).
 *
 * The create-user form marks the salary required for a JUNIOR / HR and refuses a submit without
 * one client-side, with the same message the API returns (`MONTHLY_SALARY_REQUIRED`). Mock-based:
 * the server-side refusal is proven by the API unit and real-DB specs, not here.
 */

import { test, expect, API_RE } from './fixtures'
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
