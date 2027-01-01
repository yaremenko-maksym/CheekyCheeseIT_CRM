/**
 * What the user form must not do: overwrite money nobody touched, save an amount without its
 * exchange rate, lose what was typed to a link, Back or a reload, or hide its own buttons.
 */
import type { Page, Request } from '@playwright/test'
import { test, expect, ALL_USERS, USERS } from '../../fixtures'
import { jsonValid } from '../../fixtures/route-helpers'
import { answerable } from '../../fixtures/question'
import { answerUsersList, fillPerson, openCreateForm, toStep } from '../../fixtures/user-form'
import { apiErrorEnvelopeSchema } from '../../../../../packages/shared/src/schemas/api-errors'

const WALLET = '0x' + '0'.repeat(40)
const JUNIOR = USERS.junior

const isWrite = (id: string) => (req: Request) =>
  req.url().includes(`/api/users/${id}`) && req.method() === 'PATCH'
const bodyOf = (req: Request) => JSON.parse(req.postData() ?? '{}') as Record<string, unknown>

async function openEdit(page: Page, id: string = JUNIOR.id) {
  await page.goto('/users')
  await page.getByTestId(`user-row-edit-${id}`).click()
  await expect(page.getByTestId('user-dialog-submit')).toBeEnabled()
}

/** Up to the last press of the create form, with a salary of `amount`. */
async function fillJunior(page: Page, amount: string) {
  await page.goto('/users')
  await openCreateForm(page)
  await fillPerson(page, { email: 'daryna@example.com', name: 'Дарина Ярошенко' })
  await toStep(page, 3)
  await page.getByTestId('user-dialog-legal-full-name').fill('Ярошенко Дарина Іванівна')
  await page.getByTestId('user-dialog-payment-method-USDT_ERC20').click()
  await page.getByTestId('user-dialog-wallet').fill(WALLET)
  await page.getByTestId('amount-currency-amount-input').fill(amount)
}

test.describe('User form: money', () => {
  test('a save of the name alone sends no salary, share, payout detail or email', async ({
    asAdmin: page,
  }) => {
    await openEdit(page)
    await page.getByTestId('user-dialog-name').fill('Junior Renamed')
    const patch = page.waitForRequest(isWrite(JUNIOR.id))
    await page.getByTestId('user-dialog-submit').click()
    const sent = bodyOf(await patch)
    expect(sent['displayName']).toBe('Junior Renamed')
    for (const key of [
      'monthlySalary',
      'salaryCurrency',
      'dropSharePercent',
      'seniorSharePercent',
      'email',
      'paymentMethod',
      'walletUsdtErc20',
      'bankUahIban',
    ]) {
      expect(sent, key).not.toHaveProperty(key)
    }
    await expect(page.getByTestId('user-dialog-money-confirm')).toHaveCount(0)
  })

  test('no exchange rate: a UAH salary is not saved until the retry brings one', async ({
    asAdmin: page,
  }) => {
    let failing = true
    await page.route(/\/api\/finance\/exchange-rate/, (r) =>
      failing
        ? r.fulfill({ status: 503, contentType: 'text/plain', body: 'Service Unavailable' })
        : // Raw: the rate has no @crm/shared schema (API-local `ExchangeRateResult`).
          r.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              usdUah: '40',
              usdtUah: '40',
              eurUah: '44',
              date: '20261223',
            }),
          }),
    )
    let posts = 0
    page.on('request', (req) => {
      if (req.method() === 'POST' && req.url().endsWith('/api/users')) posts += 1
    })
    await fillJunior(page, '48000')
    await page.getByLabel('Валюта').click()
    await page.getByRole('option', { name: 'UAH' }).click()
    const form = page.getByTestId('user-dialog')
    await expect(form.getByText(/Не вдалося завантажити курс валют/)).toBeVisible({
      timeout: 20_000,
    })
    await page.getByTestId('user-dialog-submit').click()
    await expect(page.getByTestId('amount-currency-amount-input')).toBeFocused()
    expect(posts).toBe(0)

    failing = false
    await page.getByTestId('user-salary-rate-retry').click()
    await expect(page.getByTestId('user-salary-rate-retry')).toHaveCount(0)
    const post = page.waitForRequest(
      (req) => req.method() === 'POST' && req.url().endsWith('/api/users'),
    )
    await page.getByTestId('user-dialog-submit').click()
    expect(bodyOf(await post)).toMatchObject({ monthlySalary: 1200, salaryCurrency: 'USD' })
    await expect(page.getByTestId('user-create-result')).toContainText(/48\s?000/)
    await expect(page.getByTestId('user-create-result')).toContainText(/1\s?200/)
  })
})

test.describe('User form: leaving the page', () => {
  const card = (page: Page) => page.getByTestId('user-dialog-leave')

  test('the link to the projects asks; «Залишитися» keeps the form, «Вийти» goes on', async ({
    asAdmin: page,
  }) => {
    await openEdit(page)
    await page.getByTestId('user-dialog-name').fill('Junior Renamed')
    const link = page.getByTestId('user-dialog').getByRole('link', { name: /Проєкти/ })
    await link.click()
    await expect(card(page)).toContainText('Незбережені зміни буде втрачено.')
    await expect(page.getByTestId('user-dialog-leave-act')).toBeEnabled()
    await page.getByTestId('user-dialog-leave-safe').click()
    await expect(card(page)).toHaveCount(0)
    await expect(page).toHaveURL(/\/users/)
    await expect(page.getByTestId('user-dialog-name')).toHaveValue('Junior Renamed')
    await link.click()
    await page.getByTestId('user-dialog-leave-act').click()
    await expect(page).toHaveURL(/\/projects/)
  })

  test('an untouched form lets the link go', async ({ asAdmin: page }) => {
    await openEdit(page)
    await page
      .getByTestId('user-dialog')
      .getByRole('link', { name: /Проєкти/ })
      .click()
    await expect(page).toHaveURL(/\/projects/)
  })

  test('the browser’s Back asks, and a write that runs is held too', async ({ asAdmin: page }) => {
    await page.goto('/projects')
    await openEditFromNav(page)
    await page.getByTestId('user-dialog-name').fill('Junior Renamed')
    await page.goBack().catch(() => {})
    await expect(card(page)).toBeVisible()
    // The router puts the address back once the question is answered.
    let saves = 0
    page.on('request', (r) => {
      if (r.method() === 'PATCH') saves += 1
    })
    await expect(page.getByTestId('user-dialog-leave-act')).toBeEnabled()
    // The second tap of a double one lands on «Зберегти», in the same task: it saves nothing.
    await page.evaluate(() => {
      for (const id of ['user-dialog-leave-safe', 'user-dialog-submit'])
        document.querySelector<HTMLElement>(`[data-testid="${id}"]`)!.click()
    })
    await expect(page).toHaveURL(/\/users/)
    await expect(card(page)).toHaveCount(0)
    await expect(page.getByTestId('user-dialog-name')).toHaveValue('Junior Renamed')
    await expect(page.getByTestId('user-dialog-submit')).not.toHaveAttribute('aria-busy')
    expect(saves).toBe(0)

    let answer = () => {}
    const held = new Promise<void>((resolve) => (answer = resolve))
    await page.route(new RegExp(`/api/users/${JUNIOR.id}$`), async (r) => {
      if (r.request().method() === 'PATCH') await held
      return r.fallback()
    })
    // Half a second after an answer a press is the rest of a double one, and saves nothing.
    await expect(async () => {
      await page.getByTestId('user-dialog-submit').click()
      await expect(page.getByTestId('user-dialog-submit')).toHaveAttribute('aria-busy', 'true', {
        timeout: 300,
      })
    }).toPass()
    await page.goBack().catch(() => {})
    await expect(card(page)).toContainText('Запит ще виконується')
    await expect(page.getByTestId('user-dialog-name')).toBeVisible()
    answer()
  })

  test('a reload is asked about while the form is changed', async ({ asAdmin: page }) => {
    await openEdit(page)
    await page.getByTestId('user-dialog-name').fill('Junior Renamed')
    const dialog = page.waitForEvent('dialog')
    const reload = page.reload({ timeout: 5_000 }).catch(() => {})
    const asked = await dialog
    expect(asked.type()).toBe('beforeunload')
    await asked.dismiss()
    await reload
    await expect(page.getByTestId('user-dialog-name')).toHaveValue('Junior Renamed')
  })
})

/** Through the sidebar, so that Back has an in-app page to go to. */
async function openEditFromNav(page: Page) {
  await page.getByRole('link', { name: 'Користувачі' }).first().click()
  await expect(page).toHaveURL(/\/users/)
  await page.getByTestId(`user-row-edit-${JUNIOR.id}`).click()
  await expect(page.getByTestId('user-dialog-submit')).toBeEnabled()
}

test.describe('User form: after the create', () => {
  test('an email held by an archived person names them', async ({ asAdmin: page }) => {
    const holder = {
      ...USERS.hr,
      id: 'a0000000-0000-4000-8000-0000000000aa',
      displayName: 'Тарас Савчук',
      email: 'daryna@example.com',
      archivedAt: '2026-10-01T00:00:00.000Z',
    }
    await page.route(/\/api\/users(\?.*)?$/, (r) =>
      r.request().method() === 'POST'
        ? jsonValid(
            r,
            apiErrorEnvelopeSchema,
            { statusCode: 409, code: 'USER_EMAIL_EXISTS', message: 'x' },
            409,
          )
        : answerUsersList(r, [...ALL_USERS, holder]),
    )
    await fillJunior(page, '1000')
    await page.getByTestId('user-dialog-submit').click()
    await expect(page.getByTestId('user-create-email-taken')).toContainText(
      'Його має Тарас Савчук (архів)',
    )
    // The form still holds what was typed, so the profile asks first.
    await page.getByTestId('user-email-holder-open').click()
    await page.getByTestId('user-dialog-leave-act').click()
    await expect(page).toHaveURL(new RegExp(`/profile/${holder.id}`))
  })
})

test('the archive dialog keeps both actions on a short screen', async ({ asAdmin: page }) => {
  // Under 640 the confirm is a bottom sheet; a low desktop window has the centred dialog.
  await page.setViewportSize({ width: 1024, height: 320 })
  await page.goto('/users')
  await page.getByTestId(`user-row-menu-${USERS.senior.id}`).click()
  await page.getByTestId(`user-row-archive-${USERS.senior.id}`).click()
  const dialog = page.getByTestId('archive-confirm-dialog')
  await expect(dialog.getByTestId('archive-warning-senior')).toBeVisible()
  for (const button of [
    dialog.getByRole('button', { name: 'Скасувати' }),
    dialog.getByTestId('archive-confirm-submit'),
  ]) {
    await expect(button).toBeInViewport({ ratio: 1 })
  }
})

// Beside the form the list stays in reach of the keyboard and of a screen reader.
test.describe('User form beside the list: the list without a pointer', () => {
  const OTHER = USERS.senior
  const typed = 'Junior Renamed'
  const name = (page: Page) => page.getByTestId('user-dialog-name')
  const card = (page: Page) => page.getByTestId('user-dialog-leave')
  const pressEnter = async (page: Page, testId: string) => {
    await page.getByTestId(testId).focus()
    await page.keyboard.press('Enter')
  }
  const answer = async (page: Page, which: 'safe' | 'act') => {
    await expect(card(page)).toContainText('Вийти без збереження?')
    await answerable(page)
    await pressEnter(page, `user-dialog-leave-${which}`)
    await expect(card(page)).toHaveCount(0)
  }

  test.beforeEach(async ({ asAdmin: page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await openEdit(page)
    await name(page).fill(typed)
  })

  test('«Редагувати» of another person asks, and the focus is never lost', async ({
    asAdmin: page,
  }) => {
    const edit = `user-row-edit-${OTHER.id}`
    await pressEnter(page, edit)
    await answer(page, 'safe')
    await expect(name(page)).toHaveValue(typed)
    await expect(page.getByTestId(edit)).toBeFocused()

    await page.keyboard.press('Enter')
    await answer(page, 'act')
    await expect(name(page)).toHaveValue(OTHER.displayName)
    await expect(page.getByTestId('user-dialog')).toHaveCount(1)
    await expect(page.getByTestId('user-dialog').locator(':focus')).toHaveCount(1)
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('user-dialog')).toHaveCount(0)
    await expect(page.getByTestId(edit)).toBeFocused()
  })

  test('«Архівувати» of another person asks', async ({ asAdmin: page }) => {
    const archive = async () => {
      await pressEnter(page, `user-row-menu-${OTHER.id}`)
      await page.getByRole('menuitem', { name: 'Архівувати' }).focus()
      await page.keyboard.press('Enter')
    }
    await archive()
    await answer(page, 'safe')
    await expect(name(page)).toHaveValue(typed)
    await expect(page.locator('body')).not.toBeFocused()

    await archive()
    await answer(page, 'act')
    const question = page.getByRole('alertdialog')
    await expect(question).toContainText(OTHER.displayName)
    await expect(question.locator(':focus')).toHaveCount(1)
  })

  test('«Додати користувача» asks', async ({ asAdmin: page }) => {
    await pressEnter(page, 'users-create-button')
    await answer(page, 'safe')
    await expect(name(page)).toHaveValue(typed)
    await expect(page.getByTestId('users-create-button')).toBeFocused()

    await page.keyboard.press('Enter')
    await answer(page, 'act')
    await expect(page.getByTestId('wizard-stepper')).toBeVisible()
    await expect(page.getByTestId('user-dialog')).toHaveCount(1)
    await expect(page.getByTestId('user-dialog').locator(':focus')).toHaveCount(1)
  })

  test('the command search stays closed on its keys, and its links ask', async ({
    asAdmin: page,
  }) => {
    await page.getByTestId(`user-row-edit-${OTHER.id}`).focus()
    await page.keyboard.press('ControlOrMeta+k')
    await expect(page.getByTestId('command-palette')).toHaveCount(0)

    await pressEnter(page, 'palette-trigger')
    await page.getByTestId('command-palette').getByRole('option', { name: 'Проєкти' }).click()
    await answer(page, 'safe')
    await expect(page).toHaveURL(/\/users/)
    await expect(name(page)).toHaveValue(typed)
  })
})

// The form changes its container at 640, 1024 and 1440 and joins the page again; the question must
// stay above it, or a turned phone leaves the form dead with nothing to answer.
test('an open question stays above the form when the window changes its size', async ({
  asAdmin: page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await openEdit(page)
  await page.getByTestId('user-dialog-name').fill('Інше ім’я')
  await page.keyboard.press('Escape')
  const stay = page.getByTestId('user-dialog-leave-safe')
  await expect(stay).toBeVisible()
  for (const width of [1280, 800, 375, 800, 1440, 375]) {
    await page.setViewportSize({ width, height: 800 })
    // A trial click passes only when nothing covers the button.
    await stay.click({ trial: true })
    await expect(stay).toBeFocused()
  }
  await answerable(page)
  await stay.click()
  await expect(stay).toHaveCount(0)
  await expect(page.getByTestId('user-dialog-name')).toHaveValue('Інше ім’я')
  await page.getByTestId('user-dialog-name').fill('Ще інше ім’я')
})
