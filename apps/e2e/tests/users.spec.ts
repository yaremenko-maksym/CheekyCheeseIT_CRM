import type { Page } from '@playwright/test'
import { test, expect, ALL_USERS, USERS, mockAuthAs } from './fixtures'
import { loadMessages, assertInCatalog } from '../fixtures/catalog'
import { pickRoles } from './fixtures/senior-roles'
import { fillPerson, openCreateForm, pickRole, toStep, withSecondHr } from './fixtures/user-form'
import { answerable } from './fixtures/question'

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

async function createSeniorViaDialog(page: Page): Promise<Record<string, unknown>> {
  const uk = await loadMessages('uk')
  const postReq = page.waitForRequest(
    (req) => req.url().includes('/api/users') && req.method() === 'POST',
  )

  await openCreateForm(page)
  await pickRole(page, assertInCatalog(uk, 'Сеньйор'), {
    email: 'newsenior@cheekycheese.dev',
    name: 'New Senior Dev',
  })

  // Wait for the "Команда" team section to appear inside the dialog
  await expect(page.getByRole('dialog').getByText('Команда', { exact: true })).toBeVisible()

  // A SENIOR needs at least one technical role (shared floor, SENIOR_MIN_ROLES).
  await pickRoles(page)
  await toStep(page, 3)
  // Everyone who signs a contract needs a legal name.
  await page.getByTestId('user-dialog-legal-full-name').fill('Сеніор Тестовий Іванович')

  // ut-14: SENIOR/ADMIN are USDT-only; `walletUsdtErc20` is required by the
  // shared `refineRequisitePresence` rule. Without it the safeParse fails
  // client-side and the POST never fires.
  await page.getByTestId('user-dialog-wallet').fill(VALID_USDT_WALLET)

  await page.getByTestId('user-dialog-submit').click()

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

    for (const width of [375, 1440]) {
      test(`${width} px: the search keeps every letter of a fast typist, and the caret in the middle`, async ({
        asAdmin: page,
      }) => {
        await page.setViewportSize({ width, height: 900 })
        await page.goto('/users')
        const search = page.getByRole('searchbox')
        await search.click()
        await page.keyboard.type('kolenko')
        await expect(search).toHaveValue('kolenko')
        await expect(page).toHaveURL(/q=kolenko$/)
        // After «ko».
        await search.evaluate((el: HTMLInputElement) => el.setSelectionRange(2, 2))
        await page.keyboard.type('va')
        await expect(search).toHaveValue('kovalenko')
        await expect(page).toHaveURL(/q=kovalenko$/)

        // The other layout has a field of its own: the text goes with the address.
        await page.setViewportSize({ width: width === 375 ? 1440 : 375, height: 900 })
        await expect(search).toHaveValue('kovalenko')
      })
    }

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
      await openCreateForm(page)
      await expect(page.getByTestId('user-dialog')).toBeVisible()
      await expect(
        page.getByRole('heading', { name: 'Новий користувач', exact: true }),
      ).toBeVisible()
    })

    test('submits POST with all required fields', async ({ asAdmin: page }) => {
      await page.goto('/users')

      const postReq = page.waitForRequest(
        (req) => req.url().includes('/api/users') && req.method() === 'POST',
      )

      await openCreateForm(page)
      await fillPerson(page, { email: 'newuser@cheekycheese.dev', name: 'New User' })
      await toStep(page, 3)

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

      await page.getByTestId('user-dialog-submit').click()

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
      await openCreateForm(page)
      const emailInput = page.getByTestId('user-dialog-email')
      await emailInput.fill('not-an-email')
      await emailInput.blur()
      await expect(page.locator('.text-destructive').first()).toBeVisible()
    })

    test('validation: empty display name shows error on blur', async ({ asAdmin: page }) => {
      await page.goto('/users')
      await openCreateForm(page)
      const nameInput = page.getByTestId('user-dialog-name')
      await nameInput.focus()
      await nameInput.blur()
      await expect(page.locator('.text-destructive').first()).toBeVisible()
    })

    test('validation: invalid telegram shows error on blur', async ({ asAdmin: page }) => {
      await page.goto('/users')
      await openCreateForm(page)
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

      await openCreateForm(page)
      await pickRole(page, assertInCatalog(uk, 'Сеньйор'), {
        email: 'senior2@cheekycheese.dev',
        name: 'Another Senior',
      })

      // Wait for team section — signals role switch has settled in the form.
      await expect(page.getByRole('dialog').getByText('Команда', { exact: true })).toBeVisible()

      // A3-3: legalFullName required for SENIOR (contract-eligible role).
      await pickRoles(page)
      await toStep(page, 3)
      await page.getByTestId('user-dialog-legal-full-name').fill('Сеніор Другий Іванович')

      // ut-14: SENIOR/ADMIN are USDT-only; without `walletUsdtErc20` the
      // shared `refineRequisitePresence` blocks safeParse and no POST fires.
      await page.getByTestId('user-dialog-wallet').fill(VALID_USDT_WALLET)

      await page.getByTestId('user-dialog-submit').click()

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
      await openCreateForm(page)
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

    // From 1440 the form stands beside the list and holds no focus of its own.
    for (const width of [1280, 1440])
      test(`from the row menu at ${width}: the name has the focus, and the menu button gets it back`, async ({
        asAdmin: page,
      }) => {
        const uk = await loadMessages('uk')
        await page.setViewportSize({ width, height: 900 })
        await page.goto('/users')
        const menu = page.getByTestId(`user-row-menu-${USERS.junior.id}`)
        await menu.click()
        await page.getByRole('menuitem', { name: assertInCatalog(uk, 'Редагувати') }).click()
        await expect(page.getByTestId('user-dialog-name')).toBeFocused()
        // The menu is gone by now, and has taken nothing back.
        await expect(page.getByRole('menu')).toHaveCount(0)
        await expect(page.getByTestId('user-dialog-name')).toBeFocused()
        await page.getByTestId('user-dialog-cancel').click()
        await expect(menu).toBeFocused()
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

    test('«Скасувати» stays where it is when the impact arrives', async ({ asAdmin: page }) => {
      let answer = () => {}
      const held = new Promise<void>((resolve) => (answer = resolve))
      await page.route(new RegExp(`/api/users/${USERS.senior.id}/archive-impact`), async (r) => {
        await held
        return r.fallback()
      })
      await page.goto('/users')
      await page.getByTestId(`user-row-menu-${USERS.senior.id}`).click()
      await page.getByTestId(`user-row-archive-${USERS.senior.id}`).click()
      const dialog = page.getByTestId('archive-confirm-dialog')
      await dialog.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)))
      const cancel = dialog.getByRole('button', { name: 'Скасувати' })
      const before = await cancel.boundingBox()
      expect(before).not.toBeNull()
      answer()
      await expect(dialog.getByTestId('archive-warning-senior')).toBeVisible()
      expect(await cancel.boundingBox()).toEqual(before)
    })

    test('cancel closes dialog without DELETE', async ({ asAdmin: page }) => {
      let deleteCalled = false
      page.on('request', (req) => {
        if (req.url().includes('/api/users/') && req.method() === 'DELETE') deleteCalled = true
      })

      await page.goto('/users')
      await page.getByTestId(`user-row-menu-${USERS.senior.id}`).click()
      await page.getByTestId(`user-row-archive-${USERS.senior.id}`).click()
      await expect(page.getByTestId('archive-confirm-dialog')).toBeVisible()
      await answerable(page)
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
      await openCreateForm(page)
      await fillPerson(page, { email: 'existing@cheekycheese.dev', name: 'Existing User' })
      await toStep(page, 3)
      // A3-3: legalFullName required for JUNIOR (contract-eligible).
      await page.getByTestId('user-dialog-legal-full-name').fill('Існуючий Користувач Іванович')
      // JUNIOR defaults to BANK_UAH_FOP — switch to USDT to skip bank fields.
      const dialog = page.getByTestId('user-dialog')
      await dialog.getByTestId('user-dialog-payment-method-USDT_ERC20').click()
      await page.getByTestId('user-dialog-wallet').fill(VALID_USDT_WALLET)
      // A JUNIOR needs a monthly salary, otherwise no POST leaves.
      await page.getByTestId('amount-currency-amount-input').fill('1000')
      await page.getByTestId('user-dialog-submit').click()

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
      await openCreateForm(page)

      await pickRole(page, assertInCatalog(uk, 'Сеньйор'))

      const dialog = page.getByTestId('user-dialog')
      await expect(dialog.getByText('Команда', { exact: true })).toBeVisible()
      await expect(dialog.locator('label').filter({ hasText: 'HR' }).first()).toBeVisible()
      // The retired «Бухгалтер» picker is gone from the team section.
      await expect(dialog.getByText('Бухгалтер')).toHaveCount(0)
      await pickRoles(page)
      await toStep(page, 3)
      await expect(dialog.getByText(assertInCatalog(uk, 'Фінанси'), { exact: true })).toBeVisible()
    })

    test('ADMIN: HR chip pre-selected when only one HR exists (ut-16)', async ({
      asAdmin: page,
    }) => {
      const uk = await loadMessages('uk')
      await page.goto('/users')
      await openCreateForm(page)
      await pickRole(page, assertInCatalog(uk, 'Сеньйор'))

      const dialog = page.getByTestId('user-dialog')
      await expect(dialog.getByText('HR Manager')).toBeVisible()
      // ut-16: single HR — chip is rendered, no remove (×) button (locked).
      const chip = page.getByTestId(`user-dialog-hr-chip-${USERS.hr.id}`)
      await expect(chip).toBeVisible()
      await expect(page.getByTestId(`user-dialog-hr-remove-${USERS.hr.id}`)).toHaveCount(0)
    })

    test('ADMIN: validation error when no HR selected (ut-16)', async ({ asAdmin: page }) => {
      const uk = await loadMessages('uk')
      await withSecondHr(page)
      await page.goto('/users')
      await openCreateForm(page)
      await pickRole(page, assertInCatalog(uk, 'Сеньйор'))
      await pickRoles(page)

      // Add one and take it away again: the chip of a removable HR has a × button.
      await page.getByTestId('user-dialog-hr-add-trigger').click()
      await page.getByTestId(`user-dialog-hr-option-${USERS.hr.id}`).click()
      await page.keyboard.press('Escape')
      await page.getByTestId(`user-dialog-hr-remove-${USERS.hr.id}`).click()
      await page.getByTestId('wizard-next-btn').click()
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
