import type { Page } from '@playwright/test'
import { vacancySchema } from '../../../../packages/shared/src/schemas/vacancies'
import { API_GLOB, expect, test } from '../fixtures'
import { assertInCatalog, loadMessages } from '../../fixtures/catalog'
import { jsonValid } from '../fixtures/route-helpers'

// Before sign-in the language comes from the browser.
test.use({ locale: 'uk-UA' })

let uk: Awaited<ReturnType<typeof loadMessages>>
test.beforeAll(async () => {
  uk = await loadMessages('uk')
})

const signedOut = (page: Page) =>
  page.route(`${API_GLOB}/auth/me`, (r) =>
    r.fulfill({ status: 401, contentType: 'text/plain', body: 'Unauthorized' }),
  )

const h1 = (page: Page) => page.getByRole('heading', { level: 1 })

test.describe('login page', () => {
  const NO_ACCESS = 'Ця адреса не має доступу до CRM. Якщо це помилка, напишіть адміністратору.'
  const NOTES: Record<string, string> = {
    unauthorized: NO_ACCESS,
    account_disabled: NO_ACCESS,
    google_error: 'Не вдалося підтвердити вхід через Google. Спробуйте ще раз.',
    invalid_state: 'Вхід не завершився. Натисніть «Увійти через Google» ще раз.',
    invite_email_mismatch:
      'Ви увійшли в інший обліковий запис Google. Відкрийте посилання з листа ще раз і виберіть адресу, на яку прийшов лист. Якщо ця адреса не має облікового запису Google, напишіть адміністратору.',
    invite_expired:
      'Термін дії запрошення закінчився. Попросіть адміністратора надіслати його ще раз.',
    invite_used:
      'Запрошення вже використано, і особистий email підтверджено. Увійдіть через Google кнопкою нижче.',
    invite_invalid:
      'Посилання не працює. Відкрийте посилання з останнього листа. Якщо листа немає, попросіть адміністратора надіслати запрошення ще раз.',
    invite_account_taken:
      'Цей обліковий запис Google не підходить для запрошення. Напишіть адміністратору.',
    account_mismatch:
      'Цей обліковий запис Google не підходить для входу. Виберіть інший або напишіть адміністратору.',
  }

  test('every error code shows its note and the title does not move', async ({ page }) => {
    await signedOut(page)
    await page.goto('/login')
    await expect(h1(page)).toHaveText(assertInCatalog(uk, 'Вхід'))
    const place = await h1(page).evaluate((el) => (el as HTMLElement).offsetTop)

    for (const [code, text] of Object.entries(NOTES)) {
      await page.goto(`/login?error=${code}`)
      const note = page.getByRole('alert')
      await expect(note).toHaveText(assertInCatalog(uk, text))
      await expect(note).toHaveAttribute('data-error-code', code)
      expect(await h1(page).evaluate((el) => (el as HTMLElement).offsetTop)).toBe(place)
    }
  })

  test('the accepted invitation shows a status', async ({ page }) => {
    await signedOut(page)
    await page.goto('/login?invited=1')
    await expect(page.getByTestId('login-invite-accepted-message')).toHaveText(
      assertInCatalog(
        uk,
        'Особистий email підтверджено. Увійдіть через Google і виберіть цю адресу.',
      ),
    )
  })

  test('the Google link: one request, same size while busy, free again after Back', async ({
    page,
  }) => {
    let asked = 0
    await signedOut(page)
    // 204: the browser stays on the page, as it does while Google is slow to answer.
    await page.route(`${API_GLOB}/auth/google`, (r) => {
      asked += 1
      return r.fulfill({ status: 204 })
    })
    await page.goto('/login')
    const link = page.getByTestId('login-google-button')
    await expect(link).toHaveText(assertInCatalog(uk, 'Увійти через Google'))
    const size = () =>
      link.evaluate((el) => [(el as HTMLElement).offsetWidth, (el as HTMLElement).offsetHeight])
    const before = await size()

    await link.click()
    await expect(link).toHaveAttribute('aria-disabled', 'true')
    await expect(link).toHaveAttribute('aria-busy', 'true')
    await expect(link).toHaveText(assertInCatalog(uk, 'Увійти через Google'))
    await expect(link).toBeFocused()
    expect(await size()).toEqual(before)
    await expect.poll(() => asked).toBe(1)
    // `click()` waits for an enabled target, and this one says it is disabled. `false` = the click
    // was prevented: the count alone could be read before a second request leaves.
    const isFollowed = await link.evaluate((el) =>
      el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })),
    )
    expect(isFollowed).toBe(false)
    expect(asked).toBe(1)

    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow')))
    await expect(link).not.toHaveAttribute('aria-disabled', 'true')
    await link.click()
    await expect.poll(() => asked).toBe(2)
  })
})

test.describe('system states', () => {
  const NOT_FOUND = 'Сторінку не знайдено'
  const FAILED = 'Не вдалося відкрити сторінку'

  test('an unknown path, signed out: the page column and the way home', async ({ page }) => {
    await signedOut(page)
    await page.goto('/no-such-page')
    await expect(h1(page)).toHaveText(assertInCatalog(uk, NOT_FOUND))
    await expect(h1(page)).toBeFocused()
    await expect(page.getByText('CheekyCheeseIT CRM')).toBeVisible()
    await page.getByTestId('not-found-home-link').click()
    await expect(page).toHaveURL(/\/login/)
  })

  test('an unknown path below a section, signed in: the shell stays', async ({ asAdmin }) => {
    await asAdmin.goto('/team/no/such/page')
    await expect(h1(asAdmin)).toHaveText(assertInCatalog(uk, NOT_FOUND))
    await expect(asAdmin.getByTestId('app-content')).toBeVisible()
    await expect(asAdmin.getByTestId('topbar-title')).toHaveText(assertInCatalog(uk, NOT_FOUND))
  })

  test('an unknown path below the administration stands at the left edge of its tabs', async ({
    asAdmin,
  }) => {
    await asAdmin.goto('/admin/nope/x')
    await expect(h1(asAdmin)).toHaveText(assertInCatalog(uk, NOT_FOUND))
    for (const width of [1440, 375]) {
      await asAdmin.setViewportSize({ width, height: 900 })
      const title = await h1(asAdmin).boundingBox()
      const tabs = await asAdmin.getByTestId('admin-tabs-nav').boundingBox()
      expect(Math.round(title!.x), `${width}`).toBe(Math.round(tabs!.x))
    }
  })

  test('a page that throws: the shell stays, another page opens, retry works', async ({
    asAdmin,
  }) => {
    let broken = true
    await asAdmin.route(`${API_GLOB}/vacancies**`, (r) =>
      broken
        ? r.fulfill({ contentType: 'text/plain', body: 'not the expected answer' })
        : // Not `fallback()`: past the mocks stands the real API, which answers the mocked session
          // with 401, and the app then leaves the page for the login.
          jsonValid(r, vacancySchema.array(), []),
    )
    await asAdmin.goto('/vacancies')
    await expect(h1(asAdmin)).toHaveText(assertInCatalog(uk, FAILED))
    await expect(h1(asAdmin)).toBeFocused()
    await expect(asAdmin.getByTestId('app-content')).toBeVisible()

    await asAdmin.locator('nav a[href="/team"]').first().click()
    await expect(asAdmin).toHaveURL(/\/team$/)
    await expect(asAdmin.getByText(assertInCatalog(uk, FAILED))).toHaveCount(0)

    await asAdmin.goto('/vacancies')
    await expect(h1(asAdmin)).toHaveText(assertInCatalog(uk, FAILED))
    broken = false
    await asAdmin.getByRole('button', { name: assertInCatalog(uk, 'Повторити') }).click()
    await expect(asAdmin.getByText(assertInCatalog(uk, 'Поки немає вакансій'))).toBeVisible()
    await expect(asAdmin).toHaveURL(/\/vacancies$/)
    await expect(asAdmin.getByText(assertInCatalog(uk, FAILED))).toHaveCount(0)
    await expect(asAdmin.getByTestId('app-content')).toBeFocused()
  })
})
