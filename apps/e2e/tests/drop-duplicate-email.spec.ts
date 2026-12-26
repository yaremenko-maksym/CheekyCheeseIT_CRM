/**
 * drop-duplicate-email.spec.ts — task-expand-drop-e2e-coverage (AC3).
 *
 * Verifies the duplicate-email flow when creating a DROP via the unified
 * UserDialog. Round-2 user testing surfaced that the 409 toast and
 * dialog-stays-open behavior was never exercised against the live
 * backend — the legacy drop-create.spec.ts mocks /users/drops 201.
 *
 * Flow:
 *   1. Create a drop via real API (`createDropViaAPI`).
 *   2. Open /users → Добавить → DROP role → fill in the *same* email.
 *   3. Submit → backend returns 409 with code USER_EMAIL_EXISTS → frontend
 *      shows the catalog-translated toast (task-i18n-stage4-task1 —
 *      `explainUserMutationError` no longer hardcodes the text, it reads the
 *      envelope's `code` through `getApiErrorMessage`).
 *   4. Dialog must stay open (operator can fix the email).
 *   5. Change the email → submit again → success (toast «Дропа створено»).
 */

import { test, expect } from './fixtures'
import {
  SEED_ADMIN_EMAIL,
  VALID_USDT_WALLET,
  loginViaApi,
  createDropViaAPI,
  cleanupDropViaAPI,
} from './fixtures'
import { loadMessages, assertInCatalog } from '../fixtures/catalog'
import { answerable } from './fixtures/question'
import { openCreateForm, pickRole, toStep } from './fixtures/user-form'

function uniqueSuffix(): string {
  return `${Date.now()}-${Math.floor(Math.random() * 1e6)}`
}

test.describe('Drop create — duplicate email UI flow (AC3)', () => {
  test('409 from /users/drops shows an alert and keeps the form; another email succeeds', async ({
    page,
  }) => {
    const uk = await loadMessages('uk')
    const suffix = uniqueSuffix()
    const dupEmail = `drop-ac3-dup-${suffix}@cheekycheese.dev`
    const firstDisplayName = `Drop AC3 Dup ${suffix}`

    await loginViaApi(page, SEED_ADMIN_EMAIL)

    // Seed: create the first drop holding `dupEmail`.
    const { dropId: firstDropId } = await createDropViaAPI(page, {
      email: dupEmail,
      displayName: firstDisplayName,
    })
    // Track a second drop created later in the flow for cleanup.
    let secondDropId: string | null = null

    try {
      // Navigate to /users and open the unified Add dialog.
      await page.goto('/users')
      await openCreateForm(page)
      const dialog = page.getByTestId('user-dialog')

      // The *duplicate* email.
      await pickRole(page, assertInCatalog(uk, 'Дроп'), {
        email: dupEmail,
        name: 'Different Display Name',
      })

      // HR is mandatory (`hrIds.length >= 1`, see UserDialog.tsx onSubmit)
      // and only auto-selects when the dataset has exactly one HR user
      // (see drop-share-slider.spec.ts `fillBaseDropFields`). This spec runs
      // against the real backend/seed, which can have 2+ HR users — pick one
      // explicitly so the submit isn't silently blocked by an empty hrIds.
      await expect(dialog.getByTestId('user-dialog-hr-multiselect')).toBeVisible()
      const hrAddTrigger = dialog.getByTestId('user-dialog-hr-add-trigger')
      if ((await hrAddTrigger.count()) > 0) {
        await hrAddTrigger.click()
        await page.locator('[data-testid^="user-dialog-hr-option-"]').first().click()
      }
      await toStep(page, 3)

      // legalFullName is REQUIRED for CREATE-mode contract-eligible roles
      // (createDropSchema superRefine, fix/drop-legal-name-persist) — without
      // it form.handleSubmit() blocks before the POST ever fires and the
      // `conflictResp` wait below times out. Persists across the retry below
      // (only the email field is refilled).
      await dialog.getByTestId('user-dialog-legal-full-name').fill('AC3 Legal Dropenko')

      // Required requisites — USDT wallet to satisfy refineRequisitePresence.
      await dialog.getByTestId('user-dialog-payment-method-USDT_ERC20').click()
      await dialog.getByTestId('user-dialog-wallet').fill(VALID_USDT_WALLET)

      // Wait for the 409 response from /api/users/drops so we know the
      // backend rejected the request.
      const conflictResp = page.waitForResponse(
        (resp) =>
          resp.url().endsWith('/api/users/drops') &&
          resp.request().method() === 'POST' &&
          resp.status() === 409,
      )
      await dialog.getByTestId('user-dialog-submit').click()
      await conflictResp

      // The refusal stands in the form, and everything typed is kept: only another email goes on.
      await expect(dialog.getByTestId('user-create-email-taken')).toBeVisible({ timeout: 8_000 })
      await answerable(page)
      await dialog.getByTestId('user-create-other-email').click()
      await expect(dialog.getByTestId('user-dialog-email')).toBeFocused()
      await dialog
        .getByTestId('user-dialog-email')
        .fill(`drop-ac3-fixed-${suffix}@cheekycheese.dev`)
      await toStep(page, 3)
      await expect(dialog.getByTestId('user-dialog-wallet')).toHaveValue(VALID_USDT_WALLET)

      const successResp = page.waitForResponse(
        (resp) =>
          resp.url().endsWith('/api/users/drops') &&
          resp.request().method() === 'POST' &&
          resp.status() >= 200 &&
          resp.status() < 300,
      )
      await dialog.getByTestId('user-dialog-submit').click()
      const successBody = (await (await successResp).json()) as { user: { id: string } } | undefined
      if (successBody?.user?.id) secondDropId = successBody.user.id

      // Toast «Дропа створено» surfaces — also asserts that the dialog flow
      // closes cleanly (navigation to the new team detail happens but the
      // assertion runs against the body root, not the dialog).
      await expect(
        page.locator('[data-feedback]').getByText(assertInCatalog(uk, 'Дропа створено')),
      ).toBeVisible({ timeout: 8_000 })
    } finally {
      await cleanupDropViaAPI(page, firstDropId)
      if (secondDropId) await cleanupDropViaAPI(page, secondDropId)
    }
  })
})
