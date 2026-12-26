/**
 * requisites-warning.spec.ts
 *
 * /profile?tab=requisites: the owner reads his payout details and changes them behind «Змінити».
 * - JUNIOR / HR choose between USDT ERC-20 and ФОП (UAH); SENIOR / ADMIN are paid in USDT only
 * - a change asks «Було / Стане» first and sends PATCH /users/me/requisites once
 */

import type { Page } from '@playwright/test'
import { test, expect, USERS, mockAuthAs, buildSelfView, API_GLOB } from './fixtures'
import { answerable } from './fixtures/question'
import { loadMessages, assertInCatalog } from '../fixtures/catalog'

/** What `buildSelfView` gives the junior. */
const SAVED_IBAN = 'UA213223130000026007233566001'
const TARGET_IBAN = 'UA113052990000026005987654321'
const TARGET_RNOKPP = '1234567890'

let uk: Record<string, string>
test.beforeAll(async () => {
  uk = await loadMessages('uk')
})

const fopTab = (page: Page, label = assertInCatalog(uk, 'ФОП (UAH)')) =>
  page.getByRole('radio', { name: label })

async function openForm(page: Page, heading = 'Junior Dev') {
  await page.goto('/profile?tab=requisites')
  await expect(page.getByRole('heading', { name: heading, level: 1 })).toBeVisible()
  await page.getByTestId('profile-edit-requisites').click()
  await expect(page.getByTestId('section-edit-save')).toBeVisible()
}

async function fillBank(page: Page, iban = TARGET_IBAN) {
  await fopTab(page).click()
  await page.getByTestId('user-dialog-bank-recipient').fill('Тест Тестенко')
  await page.getByTestId('user-dialog-bank-iban').fill(iban)
  await page.getByTestId('user-dialog-bank-rnokpp').fill(TARGET_RNOKPP)
  await page.getByTestId('section-edit-save').click()
}

function countPatches(page: Page): unknown[] {
  const sent: unknown[] = []
  page.on('request', (req) => {
    if (req.url().includes('/users/me/requisites') && req.method() === 'PATCH') {
      sent.push(req.postDataJSON())
    }
  })
  return sent
}

test.describe('Requisites edit form', () => {
  // -------------------------------------------------------------------------
  // Tab visibility
  // -------------------------------------------------------------------------

  test('Реквизиты tab visible for JUNIOR in self view', async ({ asJunior: page }) => {
    await page.goto('/profile')
    await expect(page.getByRole('heading', { name: 'Junior Dev' })).toBeVisible()
    await expect(
      page.getByRole('button', { name: assertInCatalog(uk, 'Реквізити'), exact: true }),
    ).toBeVisible()
  })

  test('Реквизиты tab visible for HR in self view (all self-viewers get requisites)', async ({
    asHr: page,
  }) => {
    // Per users-access.service.ts: every self-viewer gets 'requisites' tab.
    await page.goto('/profile')
    await expect(page.getByRole('heading', { name: 'HR Manager' })).toBeVisible()
    await expect(
      page.getByRole('button', { name: assertInCatalog(uk, 'Реквізити'), exact: true }),
    ).toBeVisible()
  })

  // -------------------------------------------------------------------------
  // Form structure
  // -------------------------------------------------------------------------

  test('JUNIOR can choose between USDT and a bank account', async ({ page }) => {
    await mockAuthAs(page, USERS.junior)
    await openForm(page)
    await expect(
      page.getByRole('radio', { name: assertInCatalog(uk, 'USDT ERC-20') }),
    ).toBeEnabled()
    await expect(fopTab(page)).toBeEnabled()
  })

  test('SENIOR is paid in USDT only and reads why', async ({ page }) => {
    await mockAuthAs(page, USERS.senior)
    await page.route(`${API_GLOB}/users/me`, (r) =>
      r.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(buildSelfView(USERS.senior)),
      }),
    )
    await openForm(page, 'Senior Dev')
    await expect(fopTab(page)).toHaveCount(0)
    await expect(page.getByText(/доступні лише виплати в USDT ERC-20/)).toBeVisible()
  })

  test('a new account asks «Було / Стане», then goes once and is named', async ({ page }) => {
    const sent = countPatches(page)
    await mockAuthAs(page, USERS.junior)
    await openForm(page)
    await fillBank(page)
    const confirm = page.getByTestId('user-dialog-money-confirm')
    await expect(confirm).toBeVisible()
    await expect(confirm).toContainText(SAVED_IBAN)
    await expect(confirm).toContainText(TARGET_IBAN)
    expect(sent).toEqual([])
    await answerable(page)
    await confirm.getByRole('button', { name: assertInCatalog(uk, 'Зберегти зміну') }).click()
    await expect(page.getByText(assertInCatalog(uk, 'Реквізити збережено')).last()).toBeVisible()
    expect(sent).toEqual([
      expect.objectContaining({
        paymentMethod: 'BANK_UAH_FOP',
        bankUahIban: TARGET_IBAN,
        bankUahRnokpp: TARGET_RNOKPP,
      }),
    ])
  })

  test('«Повернутися до форми» sends nothing and keeps the input', async ({ page }) => {
    const sent = countPatches(page)
    await mockAuthAs(page, USERS.junior)
    await openForm(page)
    await fillBank(page)
    const back = page.getByRole('button', { name: assertInCatalog(uk, 'Повернутися до форми') })
    await expect(back).toBeVisible()
    await answerable(page)
    await back.click()
    await expect(page.getByTestId('user-dialog-money-confirm')).toHaveCount(0)
    await expect(page.getByTestId('user-dialog-bank-iban')).toHaveValue(TARGET_IBAN)
    expect(sent).toEqual([])
  })

  test('an empty wallet and a wrong IBAN are named at their field, without the question', async ({
    page,
  }) => {
    await mockAuthAs(page, USERS.junior)
    await openForm(page)
    await fillBank(page, 'INVALID-IBAN')
    await expect(page.getByTestId('user-dialog-bank-iban')).toHaveAttribute('aria-invalid', 'true')
    await expect(page.getByTestId('user-dialog-money-confirm')).toHaveCount(0)

    await page.getByRole('radio', { name: assertInCatalog(uk, 'USDT ERC-20') }).click()
    await page.getByTestId('user-dialog-wallet').fill('')
    await page.getByTestId('section-edit-save').click()
    await expect(page.getByTestId('user-dialog-wallet')).toHaveAttribute('aria-invalid', 'true')
    await expect(page.getByTestId('user-dialog-money-confirm')).toHaveCount(0)
  })

  // UX-H-1 (PR #717): the longest label once ran out of its card on a phone.
  for (const [width, locale, label, heading] of [
    [320, 'en', 'Sole proprietor (UAH)', 'Payout details'],
    [375, 'en', 'Sole proprietor (UAH)', 'Payout details'],
    [320, 'uk', 'ФОП (UAH)', 'Реквізити'],
  ] as const) {
    test(`the bank account stays reachable at ${width}px in ${locale}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 })
      await mockAuthAs(page, { ...USERS.junior, locale })
      // On a phone a section is a page of its own: its h1 is the section, not the person.
      await openForm(page, assertInCatalog(await loadMessages(locale), heading))
      await expect(fopTab(page, label)).toBeInViewport({ ratio: 1 })
      await fopTab(page, label).click()
      await expect(page.getByTestId('user-dialog-bank-recipient')).toBeVisible()
    })
  }
})
