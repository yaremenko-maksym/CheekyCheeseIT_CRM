/**
 * profile-self-edit.spec.ts
 *
 * Tests for /profile — self-editing via ProfileEditFields debounced autosave.
 *
 * Pattern: mock-based (no live server needed). The profile shell calls
 * GET /users/me → UserWithPermissionsResponse. PATCH /users/me fires after
 * 800 ms debounce and triggers the "Збережено" toast on success (uk —
 * fix-round 1, task-i18n-stage3a Task 2, CI-1: `useUpdateMe`'s toast moved
 * from the Russian literal to the catalog; assert through
 * `assertInCatalog`/`loadMessages`, not a hardcoded literal).
 *
 * Note: ProfileEditFields lives inside OverviewTab (mode === 'self'). The
 * Telegram / Имя / Phone / Технологии inputs are direct children of the
 * "Личные данные" card.
 */

import { test, expect, USERS, mockAuthAs, buildSelfView, API_GLOB } from './fixtures'
import { loadMessages, assertInCatalog } from '../fixtures/catalog'

// ---------------------------------------------------------------------------
// Debounced autosave — telegram field
// ---------------------------------------------------------------------------

test.describe('Profile self-edit — debounced autosave', () => {
  test('editing Telegram fires PATCH /users/me after debounce and shows the "Збережено" toast', async ({
    page,
  }) => {
    await mockAuthAs(page, USERS.junior)
    await page.goto('/profile')

    // Wait for profile shell to render (heading from UserProfileHeader)
    await expect(page.getByRole('heading', { name: 'Junior Dev' })).toBeVisible()

    // Intercept the PATCH — register before typing
    const patchReq = page.waitForRequest(
      (req) => req.url().includes('/users/me') && req.method() === 'PATCH',
      { timeout: 8000 },
    )

    const telegramInput = page.getByLabel('Telegram')
    await telegramInput.fill('@e2e_test_handle')

    // Debounce is 800 ms — wait for the request
    const req = await patchReq
    const body = JSON.parse(req.postData() ?? '{}') as Record<string, unknown>
    expect(body.telegram).toBe('@e2e_test_handle')

    // Toast appears after successful PATCH (mock returns 200) — text comes
    // from the uk catalog now (useUpdateMe), not a hardcoded Russian literal.
    const uk = await loadMessages('uk')
    await expect(page.getByText(assertInCatalog(uk, 'Збережено'))).toBeVisible()
  })

  test('clearing Telegram sends null in PATCH payload', async ({ page }) => {
    await mockAuthAs(page, USERS.senior)
    await page.goto('/profile')
    await expect(page.getByRole('heading', { name: 'Senior Dev' })).toBeVisible()

    const patchReq = page.waitForRequest(
      (req) => req.url().includes('/users/me') && req.method() === 'PATCH',
      { timeout: 8000 },
    )

    await page.getByLabel('Telegram').clear()

    const req = await patchReq
    const body = JSON.parse(req.postData() ?? '{}') as Record<string, unknown>
    // clearing sends null (optional field)
    expect(body.telegram === null || body.telegram === '').toBe(true)
  })

  test('editing display name fires PATCH with correct displayName', async ({ page }) => {
    await mockAuthAs(page, USERS.admin)
    await page.goto('/profile')
    await expect(page.getByRole('heading', { name: 'Admin User' })).toBeVisible()

    const patchReq = page.waitForRequest(
      (req) => req.url().includes('/users/me') && req.method() === 'PATCH',
      { timeout: 8000 },
    )

    const uk1 = await loadMessages('uk')
    const nameInput = page.getByLabel(assertInCatalog(uk1, 'Ім’я та прізвище'))
    await nameInput.fill('Admin Updated')

    const req = await patchReq
    const body = JSON.parse(req.postData() ?? '{}') as Record<string, unknown>
    expect(body.displayName).toBe('Admin Updated')
  })

  test('API error during autosave keeps page intact and does not crash', async ({ page }) => {
    await mockAuthAs(page, USERS.admin)
    // Override the PATCH to return 500 after initial GET
    await page.route(`${API_GLOB}/users/me`, (r) => {
      if (r.request().method() === 'PATCH') {
        return r.fulfill({ status: 500, body: '{"message":"internal error"}' })
      }
      return r.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(buildSelfView(USERS.admin)),
      })
    })

    await page.goto('/profile')
    await expect(page.getByRole('heading', { name: 'Admin User' })).toBeVisible()

    // Type something to trigger autosave — PhoneInput's input has placeholder
    // "Номер телефону" but no <label htmlFor="phone">, so use getByPlaceholder.
    const phoneInput = page.getByPlaceholder('Номер телефону')
    const failedSave = page.waitForResponse(
      (r) => r.request().method() === 'PATCH' && r.status() === 500,
    )
    await phoneInput.fill('+380661111111')

    // The debounce has fired and the save has failed.
    await failedSave

    // Page is still showing the profile — no crash
    await expect(page.getByRole('heading', { name: 'Admin User' })).toBeVisible()
  })

  test('overview tab is visible by default on /profile', async ({ asJunior: page }) => {
    await page.goto('/profile')
    await expect(page.getByRole('heading', { name: 'Junior Dev' })).toBeVisible()
    // AnimatedTabs renders tabs as plain <button>. The overview tab content
    // ("Технологии" card or "Личные данные" card) is what's visible by default.
    const ukOverview = await loadMessages('uk')
    await expect(
      page.getByRole('button', { name: assertInCatalog(ukOverview, 'Огляд') }),
    ).toBeVisible()
    // Personal-data form section is visible (mode === 'self' renders ProfileEditFields)
    await expect(page.getByText(assertInCatalog(ukOverview, 'Особисті дані'))).toBeVisible()
  })

  test('requisites tab activates via ?tab=requisites search param', async ({ page }) => {
    await mockAuthAs(page, USERS.junior)
    await page.goto('/profile?tab=requisites')
    await expect(page.getByRole('heading', { name: 'Junior Dev' })).toBeVisible()
    // Requisites tab content is rendered — RequisitesTab self-mode shows a Card
    // with CardTitle "Реквизиты для выплат" and a CardDescription containing
    // the same phrase ("Выберите метод и заполните реквизиты для выплат").
    // Target the heading specifically to avoid strict-mode violations.
    const ukReq = await loadMessages('uk')
    await expect(
      page.getByRole('heading', { name: assertInCatalog(ukReq, 'Реквізити для виплат') }),
    ).toBeVisible()
    // Tab trigger is also visible — use exact match to avoid colliding with the
    // submit button.
    await expect(
      page.getByRole('button', { name: assertInCatalog(ukReq, 'Реквізити'), exact: true }),
    ).toBeVisible()
  })

  // -------------------------------------------------------------------------
  // Data-privacy allowlist: JUNIOR self-view MUST expose EXACTLY overview +
  // requisites. All other profile tabs (documents / finance / projects / team /
  // contract) must be absent.
  //
  // Regression guard for fixture drift (mocked-E2E guards lesson, PR #188 §6a):
  // buildSelfView(USERS.junior) mirrors users-access.service.ts:84 exactly:
  //   tabs.push('overview', 'requisites')
  // 'documents' was removed in round-3 §6a — JUNIOR profile shell does NOT
  // have a Documents tab (junior accesses /documents via sidebar nav, not
  // via a profile tab).
  // -------------------------------------------------------------------------

  test('JUNIOR self-view: ONLY overview + requisites tabs visible', async ({ asJunior: page }) => {
    // LIFO override: mockAuthAs registers /users/([^/?]+)$ AFTER /users/me —
    // the generic :id handler wins and returns buildAdminViewingUser instead of
    // buildSelfView. Re-register /users/me last so it takes LIFO priority.
    // See: fixtures.ts mockAuthAs registration order (lines 628 vs 698).
    await page.route(`${API_GLOB}/users/me`, (r) =>
      r.request().method() === 'PATCH'
        ? r.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify(USERS.junior),
          })
        : r.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify(buildSelfView(USERS.junior)),
          }),
    )

    await page.goto('/profile')
    await expect(page.getByRole('heading', { name: 'Junior Dev' })).toBeVisible()

    const ukJunior = await loadMessages('uk')
    // Allowed tabs — must be present (EXACTLY these two, per service.ts:84)
    await expect(
      page.getByRole('button', { name: assertInCatalog(ukJunior, 'Огляд'), exact: true }),
    ).toBeVisible()
    await expect(
      page.getByRole('button', { name: assertInCatalog(ukJunior, 'Реквізити'), exact: true }),
    ).toBeVisible()

    // Forbidden tabs — must be completely absent from DOM (data-privacy allowlist).
    // Each covers a distinct privacy risk for the junior role:
    //   Документи → profile tab absent (junior accesses docs via /documents nav)
    //   Фінанси   → surfaces payment history — privacy boundary for junior
    //   Проєкт    → surfaces project internals (rate, client, senior identity)
    //   Команда   → surfaces team membership and senior/drop identity
    //   Контракт  → only ADMIN-viewing-non-ADMIN gets it
    // Source: users-access.service.ts isSelf JUNIOR branch (line 84).
    await expect(
      page.getByRole('button', { name: assertInCatalog(ukJunior, 'Документи'), exact: true }),
    ).toHaveCount(0)
    await expect(
      page.getByRole('button', { name: assertInCatalog(ukJunior, 'Фінанси'), exact: true }),
    ).toHaveCount(0)
    await expect(
      page.getByRole('button', { name: assertInCatalog(ukJunior, 'Проєкт'), exact: true }),
    ).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Команда', exact: true })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Контракт', exact: true })).toHaveCount(0)
  })

  // §2c regression guard: ADMIN self-view must show ONLY overview + requisites.
  // Backend returns overview/projects/team/requisites/documents for ADMIN, but
  // the frontend filter (UserProfileShell §2c) reduces to overview+requisites.
  test('ADMIN self-view: ONLY overview + requisites tabs visible', async ({ asAdmin: page }) => {
    await page.route(`${API_GLOB}/users/me`, (r) =>
      r.request().method() === 'PATCH'
        ? r.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify(USERS.admin),
          })
        : r.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify(buildSelfView(USERS.admin)),
          }),
    )

    await page.goto('/profile')
    await expect(page.getByRole('heading', { name: 'Admin User' })).toBeVisible()

    const ukAdmin = await loadMessages('uk')
    // Allowed tabs
    await expect(
      page.getByRole('button', { name: assertInCatalog(ukAdmin, 'Огляд'), exact: true }),
    ).toBeVisible()
    await expect(
      page.getByRole('button', { name: assertInCatalog(ukAdmin, 'Реквізити'), exact: true }),
    ).toBeVisible()

    // Hidden by §2c frontend filter
    await expect(
      page.getByRole('button', { name: assertInCatalog(ukAdmin, 'Проєкти'), exact: true }),
    ).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Команда', exact: true })).toHaveCount(0)
    await expect(
      page.getByRole('button', { name: assertInCatalog(ukAdmin, 'Документи'), exact: true }),
    ).toHaveCount(0)
    await expect(
      page.getByRole('button', { name: assertInCatalog(ukAdmin, 'Фінанси'), exact: true }),
    ).toHaveCount(0)
  })

  // §2c regression guard: SENIOR self-view must show ONLY overview + requisites.
  // Backend returns overview/projects/team/requisites/documents/finance for SENIOR,
  // but the frontend filter reduces to overview+requisites.
  test('SENIOR self-view: ONLY overview + requisites tabs visible', async ({ asSenior: page }) => {
    await page.route(`${API_GLOB}/users/me`, (r) =>
      r.request().method() === 'PATCH'
        ? r.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify(USERS.senior),
          })
        : r.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify(buildSelfView(USERS.senior)),
          }),
    )

    await page.goto('/profile')
    await expect(page.getByRole('heading', { name: 'Senior Dev' })).toBeVisible()

    const ukSenior = await loadMessages('uk')
    // Allowed tabs
    await expect(
      page.getByRole('button', { name: assertInCatalog(ukSenior, 'Огляд'), exact: true }),
    ).toBeVisible()
    await expect(
      page.getByRole('button', { name: assertInCatalog(ukSenior, 'Реквізити'), exact: true }),
    ).toBeVisible()

    // Hidden by §2c frontend filter
    await expect(
      page.getByRole('button', { name: assertInCatalog(ukSenior, 'Проєкти'), exact: true }),
    ).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Команда', exact: true })).toHaveCount(0)
    await expect(
      page.getByRole('button', { name: assertInCatalog(ukSenior, 'Документи'), exact: true }),
    ).toHaveCount(0)
    await expect(
      page.getByRole('button', { name: assertInCatalog(ukSenior, 'Фінанси'), exact: true }),
    ).toHaveCount(0)
  })
})
