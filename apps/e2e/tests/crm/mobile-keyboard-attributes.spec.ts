/**
 * mobile-keyboard-attributes.spec.ts — task-mobile-keyboards.md AC4.
 *
 * `mobile-keyboard-fields.spec.ts` (apps/web + apps/landing unit guards)
 * prove every classified field's SOURCE carries the right static
 * attributes. This spec is the complement the task explicitly asks for:
 * a representative of each taxonomy class, rendered on a REAL mobile
 * viewport, asserted to have reached the actual DOM — not just the JSX.
 *
 * Mock-based (no live server needed), matching the existing
 * `profile-self-edit.spec.ts` / `projects.spec.ts` pattern — `mockAuthAs` +
 * fixture routes only.
 */
import { test, expect, USERS, mockAuthAs } from '../fixtures'
import { loadMessages, assertInCatalog } from '../../fixtures/catalog'

const MOBILE_VIEWPORT = { width: 375, height: 812 }

// task-i18n-stage3b (Task 1) — ProfileEditFields' "Ім’я та прізвище" label and
// RequisitesTab's "Реквізити для виплат" heading now come from the uk catalog.
let uk: Record<string, string>
test.beforeAll(async () => {
  uk = await loadMessages('uk')
})

test.describe('Mobile keyboard attributes on a real mobile viewport — task-mobile-keyboards.md AC4', () => {
  test('profile self-edit: money-adjacent identity fields carry the right keyboard hints', async ({
    page,
  }) => {
    await page.setViewportSize(MOBILE_VIEWPORT)
    await mockAuthAs(page, USERS.junior)
    await page.goto('/profile')
    await expect(page.getByRole('heading', { name: 'Junior Dev' })).toBeVisible()

    await page.getByTestId('profile-edit-contacts').click()
    // PERSON_NAME — own display name, autofill wanted.
    const nameInput = page.getByLabel(assertInCatalog(uk, 'Ім’я та прізвище'))
    await expect(nameInput).toHaveAttribute('autocapitalize', 'words')
    await expect(nameInput).toHaveAttribute('autocomplete', 'name')

    // HANDLE — Telegram, must NOT autocapitalize/autocorrect.
    const telegramInput = page.getByLabel('Telegram')
    await expect(telegramInput).toHaveAttribute('autocapitalize', 'off')
    await expect(telegramInput).toHaveAttribute('autocorrect', 'off')

    // PHONE
    const phoneInput = page.getByLabel(assertInCatalog(uk, 'Телефон'))
    await expect(phoneInput).toHaveAttribute('type', 'tel')
  })

  test('profile requisites: wallet/IBAN/RNOKPP fields carry the right keyboard hints', async ({
    page,
  }) => {
    await page.setViewportSize(MOBILE_VIEWPORT)
    // JUNIOR is not USDT-only (SENIOR/ADMIN are) — both payment tabs render.
    // The fixture's paymentMethod is BANK_UAH_FOP, so that tab is active by
    // default (USDT is the OTHER tab — asserted second, after switching).
    await mockAuthAs(page, USERS.junior)
    await page.goto('/profile?tab=requisites')
    await expect(
      page.getByRole('heading', { name: assertInCatalog(uk, 'Реквізити для виплат') }),
    ).toBeVisible()

    await page.getByTestId('profile-edit-requisites').click()
    // BANK_ID — IBAN must FORCE uppercase (schema is case-sensitive `/^UA\d{27}$/`).
    const ibanInput = page.getByTestId('user-dialog-bank-iban')
    await expect(ibanInput).toHaveAttribute('autocapitalize', 'characters')
    await expect(ibanInput).toHaveAttribute('autocorrect', 'off')
    await expect(ibanInput).toHaveAttribute('spellcheck', 'false')

    // INTEGER_TEXT — RNOKPP, pure-digit identifier.
    const rnokppInput = page.getByTestId('user-dialog-bank-rnokpp')
    await expect(rnokppInput).toHaveAttribute('inputmode', 'numeric')
    await expect(rnokppInput).toHaveAttribute('pattern', '[0-9]*')

    await page.getByRole('radio', { name: assertInCatalog(uk, 'USDT ERC-20') }).click()

    // WALLET_HASH — USDT wallet address, must resist
    // autocapitalize/autocorrect/spellcheck/autocomplete mangling.
    const walletInput = page.getByTestId('user-dialog-wallet')
    await expect(walletInput).toHaveAttribute('autocapitalize', 'off')
    await expect(walletInput).toHaveAttribute('autocorrect', 'off')
    await expect(walletInput).toHaveAttribute('spellcheck', 'false')
    await expect(walletInput).toHaveAttribute('autocomplete', 'off')
  })

  test('projects list: search box carries the search keyboard hint', async ({ asAdmin: page }) => {
    await page.setViewportSize(MOBILE_VIEWPORT)
    await page.goto('/projects')

    // SEARCH — type="search" + enterKeyHint="search".
    const search = page.getByTestId('projects-search-input')
    await expect(search).toHaveAttribute('type', 'search')
    await expect(search).toHaveAttribute('enterkeyhint', 'search')
  })

  test('create-project dialog: the whole-number rate field gets the digits keyboard, not type="number"', async ({
    asAdmin: page,
  }) => {
    await page.setViewportSize(MOBILE_VIEWPORT)
    await page.goto('/projects')
    // task-i18n-stage3c-pr3 fix-round A: button text now uk "Новий проєкт".
    await page.getByRole('button', { name: /новий проєкт/i }).click()
    await expect(page.getByRole('dialog')).toBeVisible()

    // AmountCurrencyInput's «Ставка» field takes digits only, so its keyboard has no separators;
    // never type="number", which silently drops the text it cannot read.
    const amountInput = page.getByTestId('amount-currency-amount-input')
    await expect(amountInput).toHaveAttribute('type', 'text')
    await expect(amountInput).toHaveAttribute('inputmode', 'numeric')
  })
})
