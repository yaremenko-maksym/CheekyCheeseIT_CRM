/**
 * drop-create-ui-regressions.spec.ts — task-e2e-fragile-points-audit.
 *
 * UI regressions from PR #63-66 user testing that were patched but had
 * NO targeted E2E coverage. Each test maps to a real bug fixed during
 * the drop role rollout:
 *
 *   1. Slider role label for DROP — `aria-label="Частка дропа у відсотках"`,
 *      NOT «Доля синьора». A pre-PR-63 build re-used the senior aria text
 *      and a UX review caught it during user testing.
 *
 *   2. Inline HR validation — deselect all HR chips and submit, expect the
 *      inline error «Выберите минимум одного HR» AND the dialog stays open
 *      (operator can add an HR and retry). Previously the submit would
 *      silently no-op when HR list was empty.
 *
 *   3. Toast «Дроп создан» on positive submit — separate from the 409
 *      retry-path covered in `drop-duplicate-email.spec.ts`. The
 *      drop-duplicate spec only asserts the toast AFTER the retry path
 *      succeeds. This test asserts the toast on the happy path so a
 *      regression that drops the toast doesn't slip through.
 *
 * All tests are mock-based — `/api/users/drops` is intercepted to return
 * 201 with a stub drop user. This is deliberately fast / isolated because
 * the contract under test is purely UI text + form behavior, not the
 * backend cascade (covered by `drop-create.spec.ts` + real-API specs).
 */

import { test, expect, USERS, API_RE, DROP_TEAM } from './fixtures'
import { jsonValid } from './fixtures/route-helpers'
import { profileUser } from './fixtures/view-builders'
import { createDropResponseSchema } from '../../../packages/shared/src/schemas/users'
import { VALID_USDT_WALLET } from './fixtures'
import { loadMessages, assertInCatalog } from '../fixtures/catalog'

// task-e2e-origin-agnostic: this used to be an env-derived ABSOLUTE origin
// (`${E2E_REAL_API_BASE ?? 'http://localhost:3001'}/api`) fixing the earlier
// hardcoded-:3001 bug, but only halfway — these `page.route()` calls are
// MOCKS, and a mock must match the browser's actual request PATH regardless
// of origin (see fixtures.ts `API_RE` comment), not depend on the dev
// remembering to set `E2E_REAL_API_BASE` to whatever the web app's real
// backend calls resolve to. Path-only matching is origin-agnostic by
// construction; the env-var indirection was still one more way this could
// silently drift out of sync.

test.describe('Drop create — UI regressions', () => {
  test('slider for DROP role exposes aria-label «Частка дропа у відсотках»', async ({
    asAdmin: page,
  }) => {
    const uk = await loadMessages('uk')
    await page.goto('/users')
    await page.getByTestId('users-create-button').click()
    await page.getByTestId('user-dialog-role-trigger').click()
    await page.getByRole('option', { name: assertInCatalog(uk, 'Дроп') }).click()

    const dialog = page.getByTestId('user-dialog')
    await expect(dialog).toBeVisible()

    // Both <input type=range> and <input type=number> render with the DROP
    // aria label. Spec §11 wording: «Частка дропа у відсотках».
    const sliders = dialog.locator('[aria-label="Частка дропа у відсотках"]')
    // 2 inputs in ShareSlider (range + number) → count must be 2.
    await expect(sliders).toHaveCount(2)

    // Senior aria text MUST NOT be present (regression catcher).
    // «синьйора» -> «сеньйора» (COPY-H-2). Catalog-checked (COPY-H-7).
    const seniorShareAria = assertInCatalog(uk, 'Частка сеньйора у відсотках')
    await expect(dialog.locator(`[aria-label="${seniorShareAria}"]`)).toHaveCount(0)
  })

  test('slider for SENIOR role still uses «Частка сеньйора у відсотках» (regression-safe)', async ({
    asAdmin: page,
  }) => {
    // Sanity: the role-flip didn't accidentally re-label SENIOR sliders too.
    const uk = await loadMessages('uk')
    await page.goto('/users')
    await page.getByTestId('users-create-button').click()
    await page.getByTestId('user-dialog-role-trigger').click()
    // task-i18n-stage3b-pr3 (Step 5): UserDialog now reads
    // `ROLE_LABEL_MESSAGES`, the legacy `ROLE_LABELS` map is gone.
    await page.getByRole('option', { name: assertInCatalog(uk, 'Сеньйор') }).click()

    const dialog = page.getByTestId('user-dialog')
    await expect(dialog).toBeVisible()
    const seniorShareAria = assertInCatalog(uk, 'Частка сеньйора у відсотках')
    const dropShareAria = assertInCatalog(uk, 'Частка дропа у відсотках')
    await expect(dialog.locator(`[aria-label="${seniorShareAria}"]`)).toHaveCount(2)
    await expect(dialog.locator(`[aria-label="${dropShareAria}"]`)).toHaveCount(0)
  })

  test('submit without HR shows inline «Виберіть щонайменше одного HR» error; dialog stays open', async ({
    asAdmin: page,
  }) => {
    const uk = await loadMessages('uk')
    // Override the /api/users mock to return NO HR users — UserDialog can't
    // auto-select what isn't there, so the HR list is empty on submit and
    // the form's inline validation must fire.
    //
    // Order matters: register this override BEFORE goto so it shadows the
    // generic fixture handler (Playwright route handlers run in
    // registration-order LIFO, so the latest wins).
    await page.route(new RegExp(`${API_RE}/users(\\?.*)?$`), (r) => {
      if (r.request().method() === 'POST') return r.fallback()
      // Return ALL users EXCEPT HRs — the picker will render with «HR ще
      // немає» and the form-level validation flags an empty hrIds.
      return r.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(Object.values(USERS).filter((u) => u.role !== 'HR')),
      })
    })

    let postFired = false
    await page.route(new RegExp(`${API_RE}/users/drops$`), (r) => {
      postFired = true
      return r.fulfill({
        status: 201,
        contentType: 'application/json',
        body: JSON.stringify({
          user: { id: 'drop-nohr-id', email: 'drop-nohr@example.dev', displayName: 'Drop NoHR' },
          teamId: 'team-nohr-id',
        }),
      })
    })

    await page.goto('/users')
    await page.getByTestId('users-create-button').click()
    await page.getByTestId('user-dialog-role-trigger').click()
    await page.getByRole('option', { name: assertInCatalog(uk, 'Дроп') }).click()

    const dialog = page.getByTestId('user-dialog')
    await dialog.getByTestId('user-dialog-email').fill('drop-nohr@example.dev')
    await dialog.getByTestId('user-dialog-name').fill('Drop NoHR')
    // legalFullName is REQUIRED for CREATE-mode contract-eligible roles
    // (createDropSchema superRefine, fix/drop-legal-name-persist). TanStack
    // Form's field-level onSubmit validators run BEFORE the top-level
    // onSubmit callback (which holds the HR check below) — leaving this
    // blank would surface the legalFullName error instead of the HR one and
    // this test would assert on the wrong message.
    await dialog.getByTestId('user-dialog-legal-full-name').fill('NoHR Legalenko')
    await dialog.getByTestId('user-dialog-payment-method-USDT_ERC20').click()
    await dialog.getByTestId('user-dialog-wallet').fill(VALID_USDT_WALLET)

    // Verify the picker actually renders the empty state — without this
    // assertion a passing test would be misleading if HR somehow leaked.
    await expect(dialog.getByText(/HR ще немає/i)).toBeVisible({ timeout: 5_000 })

    // A3-3 (#119) 3-step wizard — CREATE mode's step-1 button is
    // `wizard-next-btn`, not the edit-only `user-dialog-submit` (pre-existing
    // drift, predates fix/drop-legal-name-persist; see drop-share-slider.spec.ts).
    await dialog.getByTestId('wizard-next-btn').click()

    // Inline validation surfaces `translateZodCode('HR_REQUIRED_MIN')`.
    // Scoped to `dialog` (not `page`): the same catalog string is ALSO
    // used by a Notifications-bell item title, and an unscoped `page`
    // locator resolves to both (Playwright strict-mode violation) — the
    // error renders as a <p class="text-destructive"> sibling to the chip
    // picker, inside the dialog.
    await expect(
      dialog.getByText(assertInCatalog(uk, 'Виберіть щонайменше одного HR'), { exact: false }),
    ).toBeVisible({
      timeout: 5_000,
    })

    // Dialog MUST stay open — the operator should fix the HR and retry.
    await expect(dialog).toBeVisible()

    // The POST must NOT have fired — submit short-circuits on validation.
    expect(postFired).toBe(false)
  })

  test('toast «Дропа створено» appears and the new team opens on successful submit (happy path)', async ({
    asAdmin: page,
  }) => {
    const uk = await loadMessages('uk')
    // Mock /users/drops with the shared response shape `{ user, teamId }` (no real DB).
    await page.route(new RegExp(`${API_RE}/users/drops$`), (r) =>
      jsonValid(
        r,
        createDropResponseSchema,
        { user: profileUser(USERS.drop), teamId: DROP_TEAM.id },
        201,
      ),
    )

    await page.goto('/users')
    await page.getByTestId('users-create-button').click()
    await page.getByTestId('user-dialog-role-trigger').click()
    await page.getByRole('option', { name: assertInCatalog(uk, 'Дроп') }).click()

    const dialog = page.getByTestId('user-dialog')
    await dialog.getByTestId('user-dialog-email').fill('drop-happy@example.dev')
    await dialog.getByTestId('user-dialog-name').fill('Drop Happy Path')
    // legalFullName is REQUIRED for CREATE-mode contract-eligible roles
    // (createDropSchema superRefine, fix/drop-legal-name-persist) — without
    // it the onSubmit validator blocks before createDropSchema.safeParse()
    // ever runs, so no POST fires and no toast appears.
    await dialog.getByTestId('user-dialog-legal-full-name').fill('Happy Path Legalenko')
    await dialog.getByTestId('user-dialog-payment-method-USDT_ERC20').click()
    await dialog.getByTestId('user-dialog-wallet').fill(VALID_USDT_WALLET)

    // HR chip auto-selected (single-HR fixture). Submit.
    // A3-3 (#119) 3-step wizard — CREATE mode's step-1 button is
    // `wizard-next-btn`, not the edit-only `user-dialog-submit`.
    await dialog.getByTestId('wizard-next-btn').click()

    // Toast «Дропа створено» surfaces immediately. Sonner renders the toast
    // in a region attached to body — scope is the page, not the dialog.
    await expect(
      page.getByText(assertInCatalog(uk, 'Дропа створено'), { exact: false }),
    ).toBeVisible({
      timeout: 8_000,
    })
    // The web opens the team the API reports as `teamId`.
    await expect(page).toHaveURL(new RegExp(`/team/${DROP_TEAM.id}`))
  })
})
