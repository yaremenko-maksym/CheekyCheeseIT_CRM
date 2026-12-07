import type { Page } from '@playwright/test'
import { test, expect, ALL_USERS, USERS, mockAuthAs } from './fixtures'
import { loadMessages, assertInCatalog } from '../fixtures/catalog'
import { pickRoles } from './fixtures/senior-roles'

// ---------------------------------------------------------------------------
// Helper: fill and submit the Create SENIOR form, capturing the POST body
// ---------------------------------------------------------------------------
/**
 * Valid 42-char USDT ERC-20 placeholder (`0x` + 40 hex chars). Matches the
 * `^0x[a-fA-F0-9]{40}$` regex in `createUserSchema` so the backend accepts
 * the Create payload — without this, `refineRequisitePresence` rejects
 * the request and the POST never fires.
 */
const VALID_USDT_WALLET = '0x' + '0'.repeat(40)

/**
 * Opens the create dialog only once the list has rendered: a click that lands while the
 * route is still loading is lost and the dialog never opens (same guard as
 * users-refactor.spec.ts; reproduced on origin/main as "waiting for user-dialog-name").
 */
async function openCreateDialog(page: Page): Promise<void> {
  await expect(page.getByTestId('users-list')).toBeVisible()
  await page.getByTestId('users-create-button').click()
}

async function createSeniorViaDialog(page: Page): Promise<Record<string, unknown>> {
  const uk = await loadMessages('uk')
  const postReq = page.waitForRequest(
    (req) => req.url().includes('/api/users') && req.method() === 'POST',
  )

  await expect(page.getByTestId('users-list')).toBeVisible()
  await page.getByRole('button', { name: /додати/i }).click()
  await page.getByPlaceholder('user@cheekycheese.dev').fill('newsenior@cheekycheese.dev')
  await page.getByTestId('user-dialog-name').fill('New Senior Dev')

  // For ADMIN: change role selector to SENIOR. For HR: role is locked (no combobox, just a div).
  const roleCombo = page.getByTestId('user-dialog-role-trigger')
  const hasRoleCombo = (await roleCombo.count()) > 0
  if (hasRoleCombo) {
    await roleCombo.click()
    await page.getByRole('option', { name: assertInCatalog(uk, 'Сеньйор') }).click()
  }

  // Wait for the "Команда" team section to appear inside the dialog
  await expect(page.getByRole('dialog').getByText('Команда', { exact: true })).toBeVisible()

  // A3-3: legalFullName is required for all contract-eligible roles (SENIOR,
  // JUNIOR, HR). Without it the superRefine check in
  // createUserSchema fails client-side and the wizard blocks advance.
  await page.getByTestId('user-dialog-legal-full-name').fill('Сеніор Тестовий Іванович')

  // A SENIOR needs at least one technical role (shared floor, SENIOR_MIN_ROLES).
  await pickRoles(page)

  // ut-14: SENIOR/ADMIN are USDT-only; `walletUsdtErc20` is required by the
  // shared `refineRequisitePresence` rule. Without it the safeParse fails
  // client-side and the POST never fires.
  await page.getByTestId('user-dialog-wallet').fill(VALID_USDT_WALLET)

  // A3-3: create mode uses a 3-step wizard; step 1 «Далее» (wizard-next-btn)
  // submits POST /api/users. The old single-submit button (user-dialog-submit)
  // is only rendered in edit mode.
  await page.getByTestId('wizard-next-btn').click()

  const req = await postReq
  return JSON.parse(req.postData() ?? '{}') as Record<string, unknown>
}

// CRM root, anchored on the WHOLE url (a bare `/\/?$/` matches EVERY url, so it asserted nothing).
const CRM_ROOT = /^https?:\/\/[^/]+\/?(\?.*)?$/

test.describe('Users management page', () => {
  // ---------------------------------------------------------------------------
  // RBAC: access control
  // ---------------------------------------------------------------------------

  test.describe('Access control', () => {
    test('ADMIN can access users page', async ({ asAdmin: page }) => {
      await page.goto('/users')
      await expect(page.getByText(/користувачі/i).first()).toBeVisible()
      await expect(page.getByText(/доступ только для администратора/i)).not.toBeVisible()
    })

    test('SENIOR accessing /users gets redirected to /crm (route-guard)', async ({
      asSenior: page,
    }) => {
      // PR #184 route-guard: /users is ADMIN-only. resolveRoleHome('SENIOR')
      // = '/'. Old in-page «Доступ только для администратора» panel
      // is no longer rendered — guard redirects before the page mounts.
      await page.goto('/users')
      await expect(page).toHaveURL(CRM_ROOT, { timeout: 8_000 })
      await expect(page).not.toHaveURL(/\/users/)
    })

    test('HR accessing /users gets redirected to /crm (route-guard)', async ({ asHr: page }) => {
      // PR #184 route-guard: /users is ADMIN-only. resolveRoleHome('HR')
      // = '/'. Guard redirects before the page mounts.
      await page.goto('/users')
      await expect(page).toHaveURL(CRM_ROOT, { timeout: 8_000 })
      await expect(page).not.toHaveURL(/\/users/)
    })

    test('JUNIOR accessing /users gets redirected to /project (route-guard)', async ({
      asJunior: page,
    }) => {
      // PR #184 route-guard: /users is ADMIN-only. resolveRoleHome('JUNIOR')
      // = '/project'. Guard redirects before the page mounts.
      await page.goto('/users')
      await expect(page).toHaveURL(/\/project/, { timeout: 8_000 })
      await expect(page).not.toHaveURL(/\/users/)
    })
  })

  // ---------------------------------------------------------------------------
  // List rendering
  // ---------------------------------------------------------------------------

  test.describe('List rendering', () => {
    test('shows all users in the list', async ({ asAdmin: page }) => {
      await page.goto('/users')
      for (const u of ALL_USERS) {
        await expect(page.getByTestId(`user-row-${u.id}`)).toBeVisible()
      }
    })

    test('shows email in row meta', async ({ asAdmin: page }) => {
      await page.goto('/users')
      const seniorRow = page.getByTestId(`user-row-${USERS.senior.id}`)
      await expect(seniorRow.getByText('senior@cheekycheese.dev')).toBeVisible()
    })

    test('shows role badge in row', async ({ asAdmin: page }) => {
      await page.goto('/users')
      const adminRow = page.getByTestId(`user-row-${USERS.admin.id}`)
      await expect(adminRow.getByText('Адміністратор')).toBeVisible()
      const seniorRow = page.getByTestId(`user-row-${USERS.senior.id}`)
      await expect(seniorRow.getByText('Сеньйор')).toBeVisible()
    })

    test('shows telegram handle inside row meta', async ({ asAdmin: page }) => {
      // Telegram is a column of the table from the 1440 px width.
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.goto('/users')
      const seniorRow = page.getByTestId(`user-row-${USERS.senior.id}`)
      await expect(seniorRow.getByText('@seniordev')).toBeVisible()
    })

    test('marks current user with "Вы" label', async ({ asAdmin: page }) => {
      await page.goto('/users')
      const adminRow = page.getByTestId(`user-row-${USERS.admin.id}`)
      await expect(adminRow.getByText('Ви', { exact: true })).toBeVisible()
    })

    test('shows "Добавить" button', async ({ asAdmin: page }) => {
      await page.goto('/users')
      await expect(page.getByTestId('users-create-button')).toBeVisible()
    })

    test(`shows total count "${ALL_USERS.length} з ${ALL_USERS.length}" in header`, async ({
      asAdmin: page,
    }) => {
      await page.goto('/users')
      // Without a filter the count reads as the total alone; «N з M» appears once a filter narrows it.
      await expect(page.getByTestId('users-count')).toHaveText(
        new RegExp(`^${ALL_USERS.length} користувач`),
      )
    })
  })

  // ---------------------------------------------------------------------------
  // Search and filter
  // ---------------------------------------------------------------------------

  test.describe('Search and filter', () => {
    test('search by name filters list', async ({ asAdmin: page }) => {
      await page.goto('/users')
      await page.getByTestId('users-desk-search').fill('Senior')
      await expect(page.getByTestId(`user-row-${USERS.senior.id}`)).toBeVisible()
      await expect(page.getByTestId(`user-row-${USERS.junior.id}`)).toHaveCount(0)
    })

    test('search by email filters list', async ({ asAdmin: page }) => {
      await page.goto('/users')
      await page.getByTestId('users-desk-search').fill('junior@')
      await expect(page.getByTestId(`user-row-${USERS.junior.id}`)).toBeVisible()
      await expect(page.getByTestId(`user-row-${USERS.senior.id}`)).toHaveCount(0)
    })

    test('search by telegram filters list', async ({ asAdmin: page }) => {
      await page.goto('/users')
      await page.getByTestId('users-desk-search').fill('seniordev')
      await expect(page.getByTestId(`user-row-${USERS.senior.id}`)).toBeVisible()
    })

    test('filter by role shows only matching users', async ({ asAdmin: page }) => {
      await page.goto('/users')
      // Filter combobox shows "Все роли"
      await page.getByTestId('users-role-chip').getByRole('button').first().click()
      await page.getByRole('menuitemradio', { name: 'Джуніор' }).click()
      await expect(page.getByTestId(`user-row-${USERS.junior.id}`)).toBeVisible()
      await expect(page.getByTestId(`user-row-${USERS.senior.id}`)).toHaveCount(0)
    })

    test('clear search shows all users again', async ({ asAdmin: page }) => {
      await page.goto('/users')
      const search = page.getByTestId('users-desk-search')
      await search.fill('Senior')
      await search.clear()
      await expect(page.getByTestId(`user-row-${USERS.junior.id}`)).toBeVisible()
      await expect(page.getByTestId(`user-row-${USERS.senior.id}`)).toBeVisible()
    })

    test('no results shows reduced count', async ({ asAdmin: page }) => {
      await page.goto('/users')
      await page.getByTestId('users-desk-search').fill('zzznomatch')
      await expect(page.getByTestId('users-count')).toHaveText(/^0 з/)
    })
  })

  // ---------------------------------------------------------------------------
  // Create user dialog
  // ---------------------------------------------------------------------------

  test.describe('Create user', () => {
    test('opens create dialog with correct title', async ({ asAdmin: page }) => {
      await page.goto('/users')
      await openCreateDialog(page)
      await expect(page.getByTestId('user-dialog')).toBeVisible()
      await expect(page.getByRole('heading', { name: /новий користувач/i })).toBeVisible()
    })

    test('submits POST with all required fields', async ({ asAdmin: page }) => {
      await page.goto('/users')

      const postReq = page.waitForRequest(
        (req) => req.url().includes('/api/users') && req.method() === 'POST',
      )

      await openCreateDialog(page)
      await page.getByPlaceholder('user@cheekycheese.dev').fill('newuser@cheekycheese.dev')
      await page.getByTestId('user-dialog-name').fill('New User')

      // A3-3: legalFullName required for contract-eligible roles (JUNIOR included).
      await page.getByTestId('user-dialog-legal-full-name').fill('Новий Користувач Іванович')

      // Role is already default (JUNIOR). JUNIOR defaults to BANK_UAH_FOP
      // requisites; switch to USDT_ERC20 (smaller surface to fill) and
      // provide the wallet so `refineRequisitePresence` passes. ut-15: the
      // selector is a segmented toggle, not <label>+radio anymore.
      const dialog = page.getByTestId('user-dialog')
      await dialog.getByTestId('user-dialog-payment-method-USDT_ERC20').click()
      await page.getByTestId('user-dialog-wallet').fill(VALID_USDT_WALLET)
      // A JUNIOR needs a monthly salary (owner decision).
      await page.getByTestId('amount-currency-amount-input').fill('1000')

      // A3-3: create mode uses wizard — step 1 «Далее» (wizard-next-btn) fires
      // POST /api/users. The old user-dialog-submit is edit-mode only.
      await page.getByTestId('wizard-next-btn').click()

      const req = await postReq
      const body = JSON.parse(req.postData() ?? '{}') as Record<string, unknown>
      expect(body).toMatchObject({
        email: 'newuser@cheekycheese.dev',
        displayName: 'New User',
        monthlySalary: 1000,
      })
    })

    test('validation: invalid email shows error on blur', async ({ asAdmin: page }) => {
      await page.goto('/users')
      await openCreateDialog(page)
      const emailInput = page.getByPlaceholder('user@cheekycheese.dev')
      await emailInput.fill('not-an-email')
      await emailInput.blur()
      await expect(page.locator('.text-destructive').first()).toBeVisible()
    })

    test('validation: empty display name shows error on blur', async ({ asAdmin: page }) => {
      await page.goto('/users')
      await openCreateDialog(page)
      const nameInput = page.getByTestId('user-dialog-name')
      await nameInput.focus()
      await nameInput.blur()
      await expect(page.locator('.text-destructive').first()).toBeVisible()
    })

    test('validation: invalid telegram shows error on blur', async ({ asAdmin: page }) => {
      await page.goto('/users')
      await openCreateDialog(page)
      // Use a value that actually fails the shared telegram regex
      // (`^@?[a-zA-Z0-9_]{5,32}$`). "notelegram" matches it (10 latin chars,
      // optional `@`), so the previous test never surfaced an error. "no!"
      // is too short and contains an illegal character.
      await page.getByPlaceholder('@username').fill('no!')
      await page.getByPlaceholder('@username').blur()
      await expect(page.locator('p.text-destructive').first()).toBeVisible()
    })

    test('can select different role', async ({ asAdmin: page }) => {
      const uk = await loadMessages('uk')
      await page.goto('/users')

      const postReq = page.waitForRequest(
        (req) => req.url().includes('/api/users') && req.method() === 'POST',
      )

      await openCreateDialog(page)
      await page.getByPlaceholder('user@cheekycheese.dev').fill('senior2@cheekycheese.dev')
      await page.getByTestId('user-dialog-name').fill('Another Senior')

      await page.getByTestId('user-dialog-role-trigger').click()
      await page.getByRole('option', { name: assertInCatalog(uk, 'Сеньйор') }).click()

      // Wait for team section — signals role switch has settled in the form.
      await expect(page.getByRole('dialog').getByText('Команда', { exact: true })).toBeVisible()

      // A3-3: legalFullName required for SENIOR (contract-eligible role).
      await page.getByTestId('user-dialog-legal-full-name').fill('Сеніор Другий Іванович')
      await pickRoles(page)

      // ut-14: SENIOR/ADMIN are USDT-only; without `walletUsdtErc20` the
      // shared `refineRequisitePresence` blocks safeParse and no POST fires.
      await page.getByTestId('user-dialog-wallet').fill(VALID_USDT_WALLET)

      // A3-3: create mode uses wizard — step 1 «Далее» (wizard-next-btn) fires POST.
      await page.getByTestId('wizard-next-btn').click()

      const req = await postReq
      expect(JSON.parse(req.postData() ?? '{}')).toMatchObject({ role: 'SENIOR' })
    })

    test('cancel closes dialog without POST', async ({ asAdmin: page }) => {
      const uk = await loadMessages('uk')
      let postCalled = false
      page.on('request', (req) => {
        if (req.url().includes('/api/users') && req.method() === 'POST') postCalled = true
      })

      await page.goto('/users')
      await openCreateDialog(page)
      await expect(page.getByTestId('user-dialog')).toBeVisible()
      await page
        .getByTestId('user-dialog')
        .getByRole('button', { name: assertInCatalog(uk, 'Скасувати') })
        .click()
      await expect(page.getByTestId('user-dialog')).not.toBeVisible()
      expect(postCalled).toBe(false)
    })
  })

  // ---------------------------------------------------------------------------
  // Edit user dialog
  // ---------------------------------------------------------------------------

  test.describe('Edit user', () => {
    test('opens edit dialog with user data pre-filled', async ({ asAdmin: page }) => {
      await page.goto('/users')
      await page.getByTestId(`user-row-edit-${USERS.senior.id}`).click()

      const dialog = page.getByTestId('user-dialog')
      await expect(dialog).toBeVisible()
      await expect(page.getByRole('heading', { name: /редагувати/i })).toBeVisible()
      // Name is pre-filled
      const nameInput = page.getByTestId('user-dialog-name')
      await expect(nameInput).toHaveValue('Senior Dev')
    })

    test('edit sends PATCH request with updated data', async ({ asAdmin: page }) => {
      await page.goto('/users')
      await page.getByTestId(`user-row-edit-${USERS.senior.id}`).click()

      const patchReq = page.waitForRequest(
        (req) => req.url().includes(`/api/users/${USERS.senior.id}`) && req.method() === 'PATCH',
      )

      const nameInput = page.getByTestId('user-dialog-name')
      await nameInput.clear()
      await nameInput.fill('Senior Developer Updated')
      await page.getByTestId('user-dialog-submit').click()

      const req = await patchReq
      expect(JSON.parse(req.postData() ?? '{}')).toMatchObject({
        displayName: 'Senior Developer Updated',
      })
    })

    test('edit cancel closes dialog without PATCH', async ({ asAdmin: page }) => {
      const uk = await loadMessages('uk')
      let patchCalled = false
      page.on('request', (req) => {
        if (req.url().includes('/api/users/') && req.method() === 'PATCH') patchCalled = true
      })

      await page.goto('/users')
      await page.getByTestId(`user-row-edit-${USERS.senior.id}`).click()
      await page
        .getByTestId('user-dialog')
        .getByRole('button', { name: assertInCatalog(uk, 'Скасувати') })
        .click()
      await expect(page.getByTestId('user-dialog')).not.toBeVisible()
      expect(patchCalled).toBe(false)
    })

    test('cannot archive self from list (archive button disabled for current user)', async ({
      asAdmin: page,
    }) => {
      await page.goto('/users')
      await page.getByTestId(`user-row-menu-${USERS.admin.id}`).click()
      const archiveBtn = page.getByTestId(`user-row-archive-${USERS.admin.id}`)
      await expect(archiveBtn).toBeVisible()
      await expect(archiveBtn).toBeDisabled()
    })
  })

  // ---------------------------------------------------------------------------
  // Archive user dialog (was Delete user)
  // ---------------------------------------------------------------------------

  test.describe('Archive user', () => {
    test('opens archive confirm dialog with user name', async ({ asAdmin: page }) => {
      await page.goto('/users')
      await page.getByTestId(`user-row-menu-${USERS.senior.id}`).click()
      await page.getByTestId(`user-row-archive-${USERS.senior.id}`).click()

      const dialog = page.getByTestId('archive-confirm-dialog')
      await expect(dialog).toBeVisible()
      // SENIOR variant warning (pair-archive)
      await expect(dialog.getByTestId('archive-warning-senior')).toBeVisible()
      await expect(dialog.getByTestId('archive-confirm-user-name')).toHaveText('Senior Dev')
    })

    test('confirm sends DELETE request after name confirmation', async ({ asAdmin: page }) => {
      await page.goto('/users')
      await page.getByTestId(`user-row-menu-${USERS.senior.id}`).click()
      await page.getByTestId(`user-row-archive-${USERS.senior.id}`).click()

      const deleteReq = page.waitForRequest(
        (req) => req.url().includes(`/api/users/${USERS.senior.id}`) && req.method() === 'DELETE',
      )
      await page.getByTestId('archive-confirm-name-input').fill('Senior Dev')
      await page.getByTestId('archive-confirm-submit').click()
      expect((await deleteReq).method()).toBe('DELETE')
    })

    test('cancel closes dialog without DELETE', async ({ asAdmin: page }) => {
      let deleteCalled = false
      page.on('request', (req) => {
        if (req.url().includes('/api/users/') && req.method() === 'DELETE') deleteCalled = true
      })

      await page.goto('/users')
      await page.getByTestId(`user-row-menu-${USERS.senior.id}`).click()
      await page.getByTestId(`user-row-archive-${USERS.senior.id}`).click()
      await page
        .getByTestId('archive-confirm-dialog')
        .getByRole('button', { name: 'Скасувати' })
        .click()
      await expect(page.getByTestId('archive-confirm-dialog')).not.toBeVisible()
      expect(deleteCalled).toBe(false)
    })
  })

  // ---------------------------------------------------------------------------
  // ut-18: Sort relocated from column headers to filter bar.
  // Sort key = Select (`users-sort-key`); direction = ghost button
  // (`users-sort-direction`) with `data-dir` attribute toggling asc/desc.
  // ---------------------------------------------------------------------------

  test.describe('Sorting', () => {
    test('clicking sort-direction toggles asc → desc', async ({ asAdmin: page }) => {
      await page.goto('/users')
      // The desktop table sorts from its column headers; the direction is the header's `aria-sort`.
      const header = page.getByRole('columnheader', { name: 'Користувач' })
      const dir = header.getByRole('button')
      await expect(dir).toBeVisible()
      // Default asc; click → desc
      await expect(header).toHaveAttribute('aria-sort', 'ascending')
      await dir.click()
      await expect(header).toHaveAttribute('aria-sort', 'descending')
      await expect(page.getByTestId(`user-row-${USERS.admin.id}`)).toBeVisible()
    })

    test('selecting "За датою додавання" sorts by date', async ({ asAdmin: page }) => {
      await page.goto('/users')
      const added = page.getByRole('columnheader', { name: 'Додано' })
      await added.getByRole('button').click()
      await expect(added).not.toHaveAttribute('aria-sort', 'none')
      await expect(page.getByTestId(`user-row-${USERS.admin.id}`)).toBeVisible()
    })
  })

  // ---------------------------------------------------------------------------
  // Edge cases
  // ---------------------------------------------------------------------------

  test.describe('Edge cases', () => {
    test('empty users list renders without crash', async ({ page }) => {
      await mockAuthAs(page, USERS.admin)
      await page.route(/\/api\/users(\?.*)?$/, (r) =>
        r.fulfill({ status: 200, contentType: 'application/json', body: '[]' }),
      )
      await page.goto('/users')
      await expect(page.getByText(/користувачі/i).first()).toBeVisible()
    })

    test('API error on create shows no crash', async ({ asAdmin: page }) => {
      await page.route(/\/api\/users(\?.*)?$/, (r) => {
        if (r.request().method() === 'POST') {
          return r.fulfill({
            status: 400,
            contentType: 'application/json',
            body: '{"message":"Email already exists"}',
          })
        }
        return r.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(ALL_USERS),
        })
      })

      await page.goto('/users')
      await openCreateDialog(page)
      await page.getByPlaceholder('user@cheekycheese.dev').fill('existing@cheekycheese.dev')
      await page.getByTestId('user-dialog-name').fill('Existing User')
      // A3-3: legalFullName required for JUNIOR (contract-eligible).
      await page.getByTestId('user-dialog-legal-full-name').fill('Існуючий Користувач Іванович')
      // JUNIOR defaults to BANK_UAH_FOP — switch to USDT to skip bank fields.
      const dialog = page.getByTestId('user-dialog')
      await dialog.getByTestId('user-dialog-payment-method-USDT_ERC20').click()
      await page.getByTestId('user-dialog-wallet').fill(VALID_USDT_WALLET)
      // A JUNIOR needs a monthly salary, otherwise no POST leaves.
      await page.getByTestId('amount-currency-amount-input').fill('1000')
      // A3-3: wizard step 1 «Далее» (wizard-next-btn) fires POST.
      await page.getByTestId('wizard-next-btn').click()

      await expect(page.getByText(/користувачі/i).first()).toBeVisible()
    })

    test('telegram visible in row meta', async ({ asAdmin: page }) => {
      // Telegram is a column of the table from the 1440 px width.
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.goto('/users')
      const seniorRow = page.getByTestId(`user-row-${USERS.senior.id}`)
      await expect(seniorRow.getByText('@seniordev')).toBeVisible()
    })

    test('email visible in row meta', async ({ asAdmin: page }) => {
      await page.goto('/users')
      const seniorRow = page.getByTestId(`user-row-${USERS.senior.id}`)
      await expect(seniorRow.getByText('senior@cheekycheese.dev')).toBeVisible()
    })
  })

  // ---------------------------------------------------------------------------
  // SENIOR creation flow — team assignment (hrIds)
  // ---------------------------------------------------------------------------

  test.describe('Create SENIOR — team assignment', () => {
    test('ADMIN: POST includes hrIds array when HR is checked', async ({ asAdmin: page }) => {
      await page.goto('/users')
      const body = await createSeniorViaDialog(page)
      expect(body.role).toBe('SENIOR')
      expect(Array.isArray(body.hrIds)).toBe(true)
      expect((body.hrIds as string[]).length).toBeGreaterThan(0)
    })

    test('ADMIN: POST omits accountantId (the accountant role is retired)', async ({
      asAdmin: page,
    }) => {
      await page.goto('/users')
      const body = await createSeniorViaDialog(page)
      expect(body).not.toHaveProperty('accountantId')
    })

    test('ADMIN: POST contains correct hrId from fixtures', async ({ asAdmin: page }) => {
      await page.goto('/users')
      const body = await createSeniorViaDialog(page)
      expect(body.hrIds as string[]).toContain(USERS.hr.id)
    })

    test('ADMIN: Фінанси and Команда sections visible for SENIOR role', async ({
      asAdmin: page,
    }) => {
      const uk = await loadMessages('uk')
      await page.goto('/users')
      await openCreateDialog(page)

      await page.getByTestId('user-dialog-role-trigger').click()
      await page.getByRole('option', { name: assertInCatalog(uk, 'Сеньйор') }).click()

      const dialog = page.getByTestId('user-dialog')
      await expect(dialog.getByText(assertInCatalog(uk, 'Фінанси'), { exact: true })).toBeVisible()
      await expect(dialog.getByText('Команда', { exact: true })).toBeVisible()
      await expect(dialog.locator('label').filter({ hasText: 'HR' }).first()).toBeVisible()
      // The retired «Бухгалтер» picker is gone from the team section.
      await expect(dialog.getByText('Бухгалтер')).toHaveCount(0)
    })

    test('ADMIN: HR chip pre-selected when only one HR exists (ut-16)', async ({
      asAdmin: page,
    }) => {
      const uk = await loadMessages('uk')
      await page.goto('/users')
      await openCreateDialog(page)
      await page.getByTestId('user-dialog-role-trigger').click()
      await page.getByRole('option', { name: assertInCatalog(uk, 'Сеньйор') }).click()

      const dialog = page.getByTestId('user-dialog')
      await expect(dialog.getByText('HR Manager')).toBeVisible()
      // ut-16: single HR — chip is rendered, no remove (×) button (locked).
      const chip = page.getByTestId(`user-dialog-hr-chip-${USERS.hr.id}`)
      await expect(chip).toBeVisible()
      await expect(page.getByTestId(`user-dialog-hr-remove-${USERS.hr.id}`)).toHaveCount(0)
    })

    test('ADMIN: validation error when no HR selected (ut-16)', async ({ asAdmin: page }) => {
      const uk = await loadMessages('uk')
      await page.goto('/users')
      await openCreateDialog(page)
      await page.getByPlaceholder('user@cheekycheese.dev').fill('newsenior2@cheekycheese.dev')
      await page.getByTestId('user-dialog-name').fill('Another Senior')
      await page.getByTestId('user-dialog-role-trigger').click()
      await page.getByRole('option', { name: assertInCatalog(uk, 'Сеньйор') }).click()

      // ut-16: HR is now a chip with × button. We can only meaningfully
      // exercise this assertion when there is >1 HR in the system so the chip
      // is removable. The single-HR fixture renders it locked — skip in that
      // case to avoid asserting against an intentional UX safeguard.
      const removeBtn = page.getByTestId(`user-dialog-hr-remove-${USERS.hr.id}`)
      const removable = await removeBtn.count()
      test.skip(removable === 0, 'Skipped: only one HR in fixtures — chip is locked')

      await removeBtn.click()
      await page.getByTestId('user-dialog-submit').click()
      await expect(page.getByText(/виберіть щонайменше одного HR/i)).toBeVisible()
    })

    test('HR: accessing /users gets redirected to /crm (route-guard)', async ({ asHr: page }) => {
      // PR #184 route-guard: /users is ADMIN-only. HR is redirected to
      // resolveRoleHome('HR') = '/'. The in-page «Доступ только
      // для администратора» notice is no longer rendered — guard fires first.
      await page.goto('/users')
      await expect(page).toHaveURL(CRM_ROOT, { timeout: 8_000 })
      await expect(page).not.toHaveURL(/\/users/)
    })
  })
})
