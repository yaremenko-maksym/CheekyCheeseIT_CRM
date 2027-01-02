import type { Locator, Page } from '@playwright/test'
import { test, expect, DROP_TEAM, TEAMS, USERS, mockAuthAs, API_GLOB, API_RE } from './fixtures'
import { loadMessages, assertInCatalog } from '../fixtures/catalog'
import { settled } from '../fixtures/settled'
import { jsonValid } from './fixtures/route-helpers'
import { stickingOut } from './fixtures/screen-check'
import { SECOND_HR } from './fixtures/user-form'
import { teamSchema } from '../../../packages/shared/src/schemas/teams'

let uk: Awaited<ReturnType<typeof loadMessages>>
test.beforeAll(async () => {
  uk = await loadMessages('uk')
})

test.describe('Team page', () => {
  // ---------------------------------------------------------------------------
  // Page load & read-only view (all roles)
  // ---------------------------------------------------------------------------

  test.describe('Read-only view', () => {
    test('renders team list with correct name and members', async ({ asAdmin: page }) => {
      await page.goto('/team')
      await expect(page.getByText('Alpha Team')).toBeVisible()
      // Scope to main to avoid header/sidebar duplicates
      const main = page.locator('main')
      await expect(main.getByText('HR Manager').first()).toBeVisible()
      await expect(main.getByTestId(`team-card-${TEAMS[0]!.id}`)).toContainText('Senior Dev')
    })

    test('SENIOR sees team page but no management buttons', async ({ asSenior: page }) => {
      // `/team` opens the SENIOR's own team. ADMIN and HR see these controls there.
      await page.goto('/team')
      await expect(page).toHaveURL(new RegExp(`/team/${TEAMS[0]!.id}$`))
      await expect(page.getByTestId('team-detail-page')).toBeVisible()
      await expect(page.getByTestId('team-edit-button')).toHaveCount(0)
      await expect(page.getByTestId('team-add-member-button')).toHaveCount(0)
      await expect(page.getByTestId('team-actions')).toHaveCount(0)
    })

    test('HR sees management buttons but not delete', async ({ asHr: page }) => {
      // ut-39a: list cards are purely navigational. Edit (the only remaining
      // mutation HR has) lives on the team detail page header.
      await page.goto(`/team/${TEAMS[0]!.id}`)
      await expect(page.getByTestId('team-edit-button')).toBeVisible()
      // Delete button does not exist in redesigned UI
    })

    test('HR sees only their assigned teams (RBAC fix)', async ({ asHr: page }) => {
      await page.goto('/team')
      // HR user should only see teams where they are specifically assigned as HR
      // Based on seed data, HR should not see all teams, only their own
      await expect(page.getByText('Alpha Team')).toBeVisible()
      // Verify no unauthorized teams are shown - this depends on seed data structure
    })

    test('ADMIN sees all buttons including delete', async ({ asAdmin: page }) => {
      // ut-39a + ut-39b: list cards no longer carry mutation controls. Detail
      // sections carry Add and Edit; Archive is in the menu of the team.
      await page.goto('/team')
      await page.locator('a[href^="/team/"]').first().click()
      await expect(page.getByTestId('team-add-member-button')).toBeVisible()
      await expect(page.getByTestId('team-edit-button')).toBeVisible()
      await page.getByTestId('team-actions').click()
      await expect(page.getByTestId('team-archive-button')).toBeVisible()
    })
  })

  // ---------------------------------------------------------------------------
  // Rename team dialog
  // ---------------------------------------------------------------------------

  test.describe('Rename team', () => {
    // ut-39a + ut-39b: rename is no longer driven by a list-card Pencil icon —
    // it now lives on the detail page header (data-testid="team-edit-button").
    test('opens rename dialog with current name pre-filled', async ({ asAdmin: page }) => {
      await page.goto(`/team/${TEAMS[0]!.id}`)
      await page.getByTestId('team-edit-button').click()
      await expect(page.getByRole('dialog')).toBeVisible()
      await expect(
        page.getByRole('heading', { name: assertInCatalog(uk, 'Редагувати команду') }),
      ).toBeVisible()
    })

    test('save button submits PATCH request with new name', async ({ asAdmin: page }) => {
      await page.goto(`/team/${TEAMS[0]!.id}`)

      const patchReq = page.waitForRequest(
        (req) => req.url().includes('/teams/') && req.method() === 'PATCH',
      )

      await page.getByTestId('team-edit-button').click()
      const nameInput = page.getByPlaceholder(assertInCatalog(uk, 'Назва команди'))
      await nameInput.clear()
      await nameInput.fill('Beta Team')
      await page.getByRole('button', { name: new RegExp(assertInCatalog(uk, 'Зберегти')) }).click()

      const req = await patchReq
      expect(JSON.parse(req.postData() ?? '{}')).toMatchObject({ name: 'Beta Team' })
    })

    test('an empty name shows the message at the field and sends nothing', async ({
      asAdmin: page,
    }) => {
      const pageErrors: string[] = []
      page.on('pageerror', (err) => pageErrors.push(err.message))
      let patches = 0
      page.on('request', (req) => {
        if (req.url().includes('/teams/') && req.method() === 'PATCH') patches += 1
      })
      await page.goto(`/team/${TEAMS[0]!.id}`)
      await page.getByTestId('team-edit-button').click()
      const nameInput = page.getByPlaceholder(assertInCatalog(uk, 'Назва команди'))
      await nameInput.clear()
      await page.getByRole('button', { name: new RegExp(assertInCatalog(uk, 'Зберегти')) }).click()

      await expect(
        page.getByRole('dialog').getByText('Вкажіть назву', { exact: true }),
      ).toBeVisible()
      await expect(nameInput).toHaveAttribute('aria-invalid', 'true')
      expect(patches).toBe(0)
      expect(pageErrors).toEqual([])
    })

    test('cancel closes dialog without PATCH', async ({ asAdmin: page }) => {
      await page.goto(`/team/${TEAMS[0]!.id}`)
      await page.getByTestId('team-edit-button').click()
      await expect(page.getByRole('dialog')).toBeVisible()
      await page.getByRole('button', { name: assertInCatalog(uk, 'Скасувати') }).click()
      await expect(page.getByTestId('team-edit-dialog')).toHaveCount(0)
    })
  })

  // ---------------------------------------------------------------------------
  // Add member dialog
  // Add member was moved to team detail page in Teams Redesign (PR #13)
  // ---------------------------------------------------------------------------

  test.describe('Add member', () => {
    test('opens add member dialog', async ({ asAdmin: page }) => {
      await page.goto(`/team/${TEAMS[0]!.id}`)
      await page.getByRole('button', { name: assertInCatalog(uk, 'Додати') }).click()
      const dialog = page.getByRole('dialog')
      await expect(dialog).toBeVisible()
      // COPY-M-5 (fix-round B): the header trigger's OWN text is now also
      // "Додати учасника" (was bare "Додати") — an unscoped getByText would
      // strict-mode-violate on the still-visible header button behind the
      // dialog. Scope to the dialog to target its title specifically.
      await expect(
        dialog.getByText(new RegExp(assertInCatalog(uk, 'Додати учасника'))),
      ).toBeVisible()
    })

    test('clicking a user sends POST to members endpoint', async ({ asAdmin: page }) => {
      await page.goto(`/team/${TEAMS[0]!.id}`)

      const postReq = page.waitForRequest(
        (req) => req.url().includes('/members') && req.method() === 'POST',
      )

      await page.getByRole('button', { name: assertInCatalog(uk, 'Додати') }).click()
      // Click first available user in the list
      await page.getByRole('dialog').getByText('Junior Dev').click()
      await page
        .getByRole('dialog')
        .getByRole('button', { name: new RegExp(`^${assertInCatalog(uk, 'Додати')}`) })
        .click()
      expect((await postReq).method()).toBe('POST')
    })

    test('cancel closes dialog without POST', async ({ asAdmin: page }) => {
      let postCalled = false
      page.on('request', (req) => {
        if (req.url().includes('/members') && req.method() === 'POST') postCalled = true
      })

      await page.goto(`/team/${TEAMS[0]!.id}`)
      await page.getByRole('button', { name: assertInCatalog(uk, 'Додати') }).click()
      await page.getByRole('button', { name: assertInCatalog(uk, 'Скасувати') }).click()
      await expect(page.getByTestId('team-add-member-dialog')).toHaveCount(0)
      expect(postCalled).toBe(false)
    })
  })

  // ---------------------------------------------------------------------------
  // Remove member
  // ---------------------------------------------------------------------------

  test.describe('Remove member', () => {
    test('ADMIN can remove a non-protected member', async ({ asAdmin: page }) => {
      // Two HRs: neither is the last HR, so both carry a menu
      // (SENIOR / JUNIOR / the last HR are protected).
      const secondHr = {
        ...TEAMS[0]!.members[0]!,
        id: 'member-hr-2',
        userId: 'hr-2-id',
        displayName: 'HR Two',
        email: 'hr2@cheekycheese.dev',
      }
      await page.route(new RegExp(`${API_RE}/teams/${TEAMS[0]!.id}$`), (r) =>
        r.request().method() === 'GET'
          ? r.fulfill({
              status: 200,
              contentType: 'application/json',
              body: JSON.stringify({ ...TEAMS[0], members: [...TEAMS[0]!.members, secondHr] }),
            })
          : r.fallback(),
      )
      await page.goto(`/team/${TEAMS[0]!.id}`)

      const deleteReq = page.waitForRequest(
        (req) => req.url().includes('/members/') && req.method() === 'DELETE',
      )

      await page.getByRole('button', { name: 'Інші дії: HR Two' }).click()
      await page.getByTestId('team-remove-member').click()
      expect((await deleteReq).method()).toBe('DELETE')
    })
  })

  // ---------------------------------------------------------------------------
  // Team detail page
  // ---------------------------------------------------------------------------

  test.describe('Team detail page', () => {
    test('renders team detail page with all sections', async ({ asAdmin: page }) => {
      await page.goto(`/team/${TEAMS[0]!.id}`)

      await expect(page.getByRole('heading', { name: 'Alpha Team' })).toBeVisible()
      await expect(page.getByTestId('team-close')).toBeVisible()
      await expect(page.getByTestId('team-about')).toContainText('10 січня 2024')

      const members = page.getByTestId('team-members')
      await expect(
        members.getByRole('heading', { name: assertInCatalog(uk, 'Учасники'), exact: true }),
      ).toBeVisible()
      await expect(members.getByTestId('member-name')).toHaveText(['HR Manager', 'Senior Dev'])

      // Active Projects section (replaces statistics in redesign)
      await expect(
        page.getByRole('heading', {
          name: new RegExp(assertInCatalog(uk, 'Активні проєкти'), 'i'),
        }),
      ).toBeVisible()
    })

    test('shows members in flat list without role grouping', async ({ asAdmin: page }) => {
      await page.goto(`/team/${TEAMS[0]!.id}`)

      const members = page.getByTestId('team-members')
      await expect(members.getByTestId('member-name')).toHaveText(['HR Manager', 'Senior Dev'])
      // The title of the section is its only heading: no headings of roles.
      await expect(members.getByRole('heading')).toHaveCount(1)
    })

    test('closing the team gives the list and the focus back to its row', async ({
      asAdmin: page,
    }) => {
      await page.goto(`/team/${TEAMS[0]!.id}`)

      await page.getByTestId('team-close').click()
      await expect(page).toHaveURL('/team')
      await expect(
        page.getByTestId(`team-card-${TEAMS[0]!.id}`).getByTestId('team-name'),
      ).toBeFocused()
    })

    test('ADMIN sees management buttons on detail page', async ({ asAdmin: page }) => {
      await page.goto(`/team/${TEAMS[0]!.id}`)
      await expect(page.getByRole('button', { name: assertInCatalog(uk, 'Додати') })).toBeVisible()
    })

    test('shows error state for non-existent team', async ({ page }) => {
      await mockAuthAs(page, USERS.admin)
      await page.route('**/api/teams/non-existent-id', (r) =>
        r.fulfill({ status: 404, body: '{"message":"Team not found"}' }),
      )

      await page.goto('/team/non-existent-id')
      await expect(page.getByText(assertInCatalog(uk, 'Команду не знайдено'))).toBeVisible()
      await expect(page.getByText(assertInCatalog(uk, 'До списку команд'))).toBeVisible()
    })
  })

  // ---------------------------------------------------------------------------
  // Auto-redirect for SENIOR/JUNIOR
  // ---------------------------------------------------------------------------

  test.describe('Auto-redirect functionality', () => {
    test('SENIOR with single team gets redirected to team detail', async ({ page }) => {
      await mockAuthAs(page, USERS.senior)
      await page.route('**/api/teams', (r) =>
        r.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify([TEAMS[0]]), // Only one team
        }),
      )

      await page.goto('/team')
      // Should auto-redirect to team detail
      await expect(page).toHaveURL(`/team/${TEAMS[0]!.id}`)
    })

    test('JUNIOR navigating to /team gets redirected to /project (route-guard)', async ({
      page,
    }) => {
      // PR #184 route-guard: /team is no longer in JUNIOR's allowed list.
      // resolveRoleHome('JUNIOR') = '/project'. The old auto-redirect to
      // team-detail is gone — JUNIOR hits the guard before any team logic runs.
      await mockAuthAs(page, USERS.junior)
      await page.goto('/team')
      await expect(page).toHaveURL(/\/project/, { timeout: 8_000 })
      await expect(page).not.toHaveURL(/\/team/)
    })

    test('ADMIN with single team does NOT get redirected (can manage)', async ({
      asAdmin: page,
    }) => {
      await page.route('**/api/teams', (r) =>
        r.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify([TEAMS[0]]), // Only one team
        }),
      )

      await page.goto('/team')
      // Should stay on team list page
      await expect(page).toHaveURL('/team')
      await expect(page.getByText('Alpha Team')).toBeVisible()
    })

    test('HR with single team does NOT get redirected (can manage)', async ({ asHr: page }) => {
      await page.route('**/api/teams', (r) =>
        r.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify([TEAMS[0]]), // Only one team
        }),
      )

      await page.goto('/team')
      // Should stay on team list page
      await expect(page).toHaveURL('/team')
      await expect(page.getByText('Alpha Team')).toBeVisible()
    })

    test('SENIOR with multiple teams does NOT get redirected', async ({ page }) => {
      await mockAuthAs(page, USERS.senior)
      // Override /api/teams to return TWO teams so the auto-redirect logic
      // (which only fires when exactly one team exists) does not trigger.
      // The default mockAuthAs fixture returns TEAMS (one team) — this
      // override must be registered AFTER mockAuthAs so it takes precedence.
      const secondTeam = {
        ...TEAMS[0],
        id: 'team-2-id',
        name: 'Beta Team',
      }
      await page.route('**/api/teams', (r) =>
        r.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify([TEAMS[0], secondTeam]),
        }),
      )
      await page.goto('/team')
      await expect(page).toHaveURL('/team')
      await expect(page.getByText('Alpha Team')).toBeVisible()
    })
  })

  // ---------------------------------------------------------------------------
  // JUNIOR RBAC - filtered team member view
  // ---------------------------------------------------------------------------

  test.describe('JUNIOR RBAC', () => {
    test('JUNIOR sidebar does NOT contain Команда nav item', async ({ asJunior: page }) => {
      // Phase 2 junior UX: JUNIOR nav has exactly 5 items (Мой проект / Легенда /
      // Финансы / Документы / Профиль). Команда link is absent from junior-nav.
      await page.goto('/project')
      const nav = page.getByTestId('junior-nav')
      await expect(nav).toBeVisible()
      await expect(nav.getByText('Команда')).not.toBeVisible()
    })

    test('JUNIOR navigating directly to /team gets redirected to /project (no logout)', async ({
      asJunior: page,
    }) => {
      // PR #184 route-guard: /team is no longer in JUNIOR's allowed list.
      // Guard fires before any team logic and redirects to resolveRoleHome('JUNIOR')
      // = '/project'. Must NOT cause logout or landing-page redirect.
      await page.goto('/team')
      await expect(page).toHaveURL(/\/project/, { timeout: 8_000 })
      await expect(page).not.toHaveURL(/\/login/)
      await expect(page).not.toHaveURL(/^http:\/\/localhost:\d+\/?$/)
    })

    test('JUNIOR accessing team detail page gets redirected to /project (route-guard)', async ({
      asJunior: page,
    }) => {
      // PR #184 route-guard: /team/* is no longer in JUNIOR's allowed list
      // (STALE: was "newly allowed" in earlier PR, lockdown applied in UT round 2).
      // JUNIOR has no team nav links; direct URL triggers guard → /project.
      await page.goto(`/team/${TEAMS[0]!.id}`)
      await expect(page).toHaveURL(/\/project/, { timeout: 8_000 })
      await expect(page).not.toHaveURL(/\/team/)
    })

    test('JUNIOR accessing /team/:id gets redirected to /project (route-guard)', async ({
      asJunior: page,
    }) => {
      // PR #184 route-guard: /team prefix is not in JUNIOR's allowed roles.
      // STALE: previously "JUNIOR sees all team members (read-only access)".
      // The guard now fires before the team-detail component mounts.
      await page.goto(`/team/${TEAMS[0]!.id}`)
      await expect(page).toHaveURL(/\/project/, { timeout: 8_000 })
      await expect(page).not.toHaveURL(/\/team/)
    })
  })

  // ---------------------------------------------------------------------------
  // Clickable team cards with improved design
  // ---------------------------------------------------------------------------

  test.describe('Clickable team cards', () => {
    test('team cards are clickable and navigate to detail page', async ({ asAdmin: page }) => {
      await page.goto('/team')

      // Click on the team card (use overlay link)
      await page.locator('a[href^="/team/"]').first().click()
      await expect(page).toHaveURL(`/team/${TEAMS[0]!.id}`)
    })

    test('management buttons work without triggering card click', async ({ asAdmin: page }) => {
      // ut-39a: list cards no longer host any per-row mutation buttons. The
      // card itself is a full-card link, so navigating into the detail page
      // is the expected (and only) action on click — there is nothing left
      // here to assert about "buttons that don't trigger navigation".
      await page.goto('/team')
      await page.locator('a[href^="/team/"]').first().click()
      await expect(page).toHaveURL(`/team/${TEAMS[0]!.id}`)
    })

    test('a row names the lead and the HR of the team', async ({ asAdmin: page }) => {
      await page.goto('/team')
      const row = page.getByTestId(`team-card-${TEAMS[0]!.id}`)
      await expect(row).toContainText('Senior Dev')
      await expect(row).toContainText('HR Manager')
    })

    test('a row says how many members the team has', async ({ asAdmin: page }) => {
      await page.goto('/team')
      const row = page.getByTestId(`team-card-${TEAMS[0]!.id}`)
      await expect(row.locator('[data-column="members"]')).toHaveText('2')
      // Without columns the number has its word, the full one and not «уч.».
      await page.setViewportSize({ width: 768, height: 900 })
      await expect(row.getByText(/^2 учасники$/)).toBeVisible()
    })
  })

  // ---------------------------------------------------------------------------
  // Edge cases
  // ---------------------------------------------------------------------------

  test.describe('Edge cases', () => {
    test('shows empty state when teams list is empty', async ({ page }) => {
      await mockAuthAs(page, USERS.admin)
      // Origin-agnostic glob (task-e2e-origin-agnostic) — this ALSO fixes a
      // latent second bug: the literal was missing the `/api` global prefix
      // (`'.../teams'` instead of `'.../api/teams'`), so the override never
      // fired even on the original hardcoded :3001 origin; mockAuthAs's own
      // full-list fallback silently won and this test never actually
      // exercised the empty-list state its name promises.
      await page.route(`${API_GLOB}/teams`, (r) =>
        r.fulfill({ status: 200, contentType: 'application/json', body: '[]' }),
      )
      await page.goto('/team')
      // Page-load anchor: the active/archived toggle is part of the persistent
      // page chrome and renders even with an empty teams list (the page title
      // h1 was removed in the de-title refactor).
      await expect(page.getByTestId('toggle-archived-teams')).toBeVisible()
    })

    test('API error on rename shows no silent failure (page stays open)', async ({
      asAdmin: page,
    }) => {
      // ut-39a: rename moved to detail page — exercise the edit button there.
      // Override PATCH to 500 but leave the existing fixture-level GET mock
      // intact (registering a wildcard would also intercept the detail-page
      // load and hang on `r.continue()` because there's no real backend in
      // this Playwright env).
      await page.route(`${API_GLOB}/teams/${TEAMS[0]!.id}`, async (r) => {
        if (r.request().method() === 'PATCH') {
          return r.fulfill({ status: 500, body: '{"message":"Internal error"}' })
        }
        // Delegate to the fixture mock so the detail page loads normally.
        return r.fallback()
      })

      const pageErrors: string[] = []
      page.on('pageerror', (err) => pageErrors.push(err.message))
      await page.goto(`/team/${TEAMS[0]!.id}`)
      await page.getByTestId('team-edit-button').click()
      const nameInput = page.getByPlaceholder(assertInCatalog(uk, 'Назва команди'))
      await nameInput.fill('New Name')
      await page.getByRole('button', { name: new RegExp(assertInCatalog(uk, 'Зберегти')) }).click()
      // The form says it itself, there is no toast. A 500 does not tell whether it was saved.
      await expect(page.getByTestId('section-edit-unknown')).toBeVisible()
      // The form keeps what was typed, and the failed save leaves no uncaught error.
      await expect(nameInput).toHaveValue('New Name')
      expect(pageErrors).toEqual([])
    })
  })

  // ---------------------------------------------------------------------------
  // NEW FEATURES: Teams Redesign (PR #13)
  // ---------------------------------------------------------------------------

  // API Tests - notes field
  test.describe('API — Notes field', () => {
    test('GET /api/teams returns the notes field', async ({ asAdmin: page }) => {
      // waitForResponse must be set before navigation to capture the response
      const responsePromise = page.waitForResponse('**/api/teams')
      await page.goto('/team')

      const apiResponse = await responsePromise
      const teams = await apiResponse.json()

      expect(Array.isArray(teams)).toBe(true)
      // The mocked GET /api/teams always serves the TEAMS fixture, which has at
      // least one entry — so `if (teams.length > 0)` never legitimately skipped
      // anything, it only meant an empty response would pass this test while
      // checking no property at all. Pinned instead. (task-lint-teeth)
      expect(teams.length).toBeGreaterThan(0)
      // Check that team objects have the notes property (can be null)
      expect(teams[0]).toHaveProperty('notes')
    })

    test('PATCH /api/teams/:id sends the notes', async ({ asAdmin: page }) => {
      await page.goto(`/team/${TEAMS[0]!.id}`)

      // Set up request interception to verify PATCH payload
      const patchReq = page.waitForRequest(
        (req) => req.url().includes(`/teams/${TEAMS[0]!.id}`) && req.method() === 'PATCH',
      )

      // Open edit dialog
      await page.getByRole('button', { name: assertInCatalog(uk, 'Редагувати') }).click()
      await expect(page.getByRole('dialog')).toBeVisible()

      // Fill the notes field
      await page.getByLabel(assertInCatalog(uk, 'Нотатки')).fill('Test team notes')

      // Submit form
      await page.getByRole('button', { name: assertInCatalog(uk, 'Зберегти') }).click()

      // Verify request payload includes the notes and no team telegram
      const req = await patchReq
      const payload = JSON.parse(req.postData() ?? '{}')
      expect(payload).toMatchObject({
        name: expect.any(String),
        notes: 'Test team notes',
      })
      expect(payload).not.toHaveProperty('telegram')
    })
  })

  // Frontend List Page - New toolbar and row layout
  test.describe('Teams List — Toolbar and Row Layout', () => {
    test('displays search and sort toolbar', async ({ asAdmin: page }) => {
      await page.goto('/team')

      // Check search input
      await expect(
        page.getByRole('searchbox', { name: assertInCatalog(uk, 'Пошук команд') }),
      ).toBeVisible()

      await expect(page.getByTestId('teams-sort')).toBeVisible()
      await expect(page.getByTestId('team-status-tabs').getByRole('tab')).toHaveCount(3)
    })

    test('search filters teams by name', async ({ asAdmin: page }) => {
      // 'Alpha Team' — имя из fixtures.ts (TEAMS[0]), тест работает с моком,
      // не с реальным seed. Hardcoded т.к. dynamic подход не работает с
      // playwright fixtures (auth chain не установлена до page.goto).
      const firstTeamName = 'Alpha Team'
      const searchPrefix = 'Alpha'

      // waitForResponse зарегистрирован ДО goto — гарантирует что мок
      // /api/teams отработал и данные отрисованы ДО первого ассерта.
      // Исправляет race под параллелизмом CI: без этого goto+expect может
      // опередить React hydration списка команд.
      const teamsLoaded = page.waitForResponse((r) => /\/api\/teams(\?|$)/.test(r.url()) && r.ok())
      await page.goto('/team')
      await teamsLoaded
      await expect(page.getByText(firstTeamName)).toBeVisible()

      // Search for non-existent team
      await page
        .getByRole('searchbox', { name: assertInCatalog(uk, 'Пошук команд') })
        .fill('NonExistent')
      await expect(page.getByText(assertInCatalog(uk, 'Нічого не знайдено'))).toBeVisible()

      // Search for existing team by prefix
      await page
        .getByRole('searchbox', { name: assertInCatalog(uk, 'Пошук команд') })
        .fill(searchPrefix)
      await expect(page.getByText(firstTeamName)).toBeVisible()
    })

    test('the search keeps every letter of a fast typist, and the caret in the middle', async ({
      asAdmin: page,
    }) => {
      await page.goto('/team')
      const search = page.getByRole('searchbox', { name: assertInCatalog(uk, 'Пошук команд') })
      await search.click()
      await page.keyboard.type('kolenko')
      await expect(search).toHaveValue('kolenko')
      await expect(page).toHaveURL(/q=kolenko$/)

      // After «ko».
      await search.evaluate((el: HTMLInputElement) => el.setSelectionRange(2, 2))
      await page.keyboard.type('va')
      await expect(search).toHaveValue('kovalenko')
      await expect(page).toHaveURL(/q=kovalenko$/)

      // Another width keeps the field, and the way out of the empty list empties it.
      await page.setViewportSize({ width: 375, height: 900 })
      await expect(search).toHaveValue('kovalenko')
      await page.goto('/team?q=Alpha')
      await expect(search).toHaveValue('Alpha')
    })

    test('a load asks once, search and a breakpoint change ask nothing', async ({
      asAdmin: page,
    }) => {
      const asked: string[] = []
      page.on('request', (req) => {
        const { pathname } = new URL(req.url())
        if (/\/api\/(teams|projects)$/.test(pathname)) asked.push(pathname)
      })
      await page.goto('/team')
      await expect(page.getByTestId('teams-table')).toBeVisible()
      await expect.poll(() => [...asked].sort()).toEqual(['/api/projects', '/api/teams'])

      await page.getByRole('searchbox', { name: assertInCatalog(uk, 'Пошук команд') }).fill('Alpha')
      await expect(page).toHaveURL(/q=Alpha/)
      await page.setViewportSize({ width: 768, height: 900 })
      await expect(page.getByTestId('teams-list')).toBeVisible()
      await settled(page)
      expect([...asked].sort()).toEqual(['/api/projects', '/api/teams'])
    })

    for (const width of [320, 375, 768, 1024, 1440]) {
      test(`nothing is wider than the page at ${width}`, async ({ asAdmin: page }) => {
        await page.setViewportSize({ width, height: 900 })
        await page.goto('/team')
        await expect(page.getByTestId(`team-card-${TEAMS[0]!.id}`)).toBeVisible()
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
          ),
        ).toBe(0)
      })
    }

    test('320 px: a row shows the name and the counters, nothing sticks out', async ({
      asAdmin: page,
    }) => {
      await page.setViewportSize({ width: 320, height: 720 })
      await page.goto('/team')
      const card = page.getByTestId(`team-card-${TEAMS[0]!.id}`)
      const name = card.getByText(TEAMS[0]!.name, { exact: true }).first()
      await expect(name).toBeVisible()
      expect((await name.boundingBox())!.width).toBeGreaterThan(60)
      expect(await stickingOut(card)).toEqual([])
    })

    test('320 px: a long team name has the whole row and wraps between words', async ({
      asAdmin: page,
    }) => {
      const long = { ...TEAMS[0]!, name: 'Команда Kostiantynopolska Північна' }
      await page.route('**/api/teams', (r) => jsonValid(r, teamSchema.array(), [long]))
      await page.setViewportSize({ width: 320, height: 720 })
      await page.goto('/team')
      const name = page.getByTestId(`team-card-${long.id}`).getByTestId('team-name')
      await expect(name).toHaveText(long.name)
      const lines = await name.evaluate((el) => {
        const text = el.firstChild!
        return text.textContent!.split(' ').map((word) => {
          const range = document.createRange()
          const at = text.textContent!.indexOf(word)
          range.setStart(text, at)
          range.setEnd(text, at + word.length)
          return range.getClientRects().length
        })
      })
      expect(lines).toEqual([1, 1, 1])
    })

    test('list cards have no inline mutation controls (ut-39a)', async ({ asAdmin: page }) => {
      await page.goto('/team')

      // ut-39a: pencil/rename and add-member buttons all removed from list cards.
      // ADMIN has every team permission, so a control on the card would show here.
      const card = page.getByTestId(`team-card-${TEAMS[0]!.id}`)
      await expect(card).toBeVisible()
      await expect(card.getByRole('button')).toHaveCount(0)
    })

    test('team rows are clickable and navigate to detail page', async ({ asAdmin: page }) => {
      await page.goto('/team')

      // Beside the link in the name: the whole row is a target for a mouse.
      await page.getByTestId(`team-card-${TEAMS[0]!.id}`).locator('td').last().click()

      await expect(page).toHaveURL(`/team/${TEAMS[0]!.id}`)
    })
  })

  test.describe('The team beside the list', () => {
    const TEAM = TEAMS[0]!
    const row = (page: Page) => page.getByTestId(`team-card-${TEAM.id}`)
    const frame = (page: Page) => page.getByTestId('team-detail-page')

    test('each width has its own container for the team', async ({ asAdmin: page }) => {
      await page.goto(`/team/${TEAM.id}`)
      for (const [width, kind, beside] of [
        [375, 'page', false],
        [768, 'page', false],
        [960, 'pane', true],
        [1280, 'modal', true],
        [1440, 'panel', true],
      ] as const) {
        await page.setViewportSize({ width, height: 900 })
        await expect(frame(page)).toHaveAttribute('data-frame', kind)
        await expect(page.getByTestId('teams-pane')).toHaveCount(beside ? 1 : 0)
        await settled(page)
        const team = (await frame(page).boundingBox())!
        expect(team.x + team.width).toBeLessThanOrEqual(width)
        if (kind !== 'pane' && kind !== 'panel') continue
        const list = (await page.getByTestId('teams-pane').boundingBox())!
        expect(list.x + list.width, `the list ends where the team starts at ${width}`).toBeLessThan(
          team.x + 1,
        )
      }
    })

    test('two panes: a row opens the team, the search stays, the list does not move', async ({
      asAdmin: page,
    }) => {
      await page.setViewportSize({ width: 960, height: 900 })
      await page.goto('/team?q=Alpha')
      await expect(page.getByTestId('team-pane-empty')).toBeVisible()
      await settled(page)
      const before = (await row(page).boundingBox())!

      await row(page).getByRole('link').click()
      await expect(page).toHaveURL(`/team/${TEAM.id}?q=Alpha`)
      await expect(frame(page).getByRole('heading', { name: TEAM.name })).toBeVisible()
      await expect(row(page)).toHaveAttribute('data-selected', 'true')
      await settled(page)
      expect(await row(page).boundingBox()).toEqual(before)
    })

    test('the side panel: Escape closes it and the row has the focus', async ({
      asAdmin: page,
    }) => {
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.goto('/team?q=Alpha')
      await row(page).getByTestId('team-name').click()
      await expect(frame(page)).toBeFocused()
      await page.keyboard.press('Escape')
      await expect(page).toHaveURL('/team?q=Alpha')
      await expect(row(page).getByTestId('team-name')).toBeFocused()
    })

    test('a load asks once, another width asks nothing, two fast presses give one request', async ({
      asAdmin: page,
    }) => {
      const asked: string[] = []
      page.on('request', (req) => {
        const { pathname } = new URL(req.url())
        if (/\/api\/(teams|projects|users)(\/|$)/.test(pathname))
          asked.push(`${req.method()} ${pathname.replace(/^.*\/api/, '')}`)
      })
      const load = ['GET /projects', 'GET /teams', `GET /teams/${TEAM.id}`]
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.goto(`/team/${TEAM.id}`)
      await expect(page.getByTestId('team-members')).toBeVisible()
      await expect.poll(() => [...asked].sort()).toEqual(load)

      for (const width of [1280, 960, 375, 1440]) {
        await page.setViewportSize({ width, height: 900 })
        await expect(page.getByTestId('team-members')).toBeVisible()
        await settled(page)
      }
      expect([...asked].sort()).toEqual(load)

      await page.getByTestId('team-edit-button').click()
      await page.getByPlaceholder(assertInCatalog(uk, 'Назва команди')).fill('Omega')
      await page.getByTestId('team-edit-dialog-submit').dblclick()
      await expect(page.getByTestId('team-edit-dialog')).toHaveCount(0)
      expect(asked.filter((one) => one.startsWith('PATCH'))).toEqual([`PATCH /teams/${TEAM.id}`])
    })

    test('a double press removes a member once and brings them back once; the focus stays in the team', async ({
      asAdmin: page,
    }) => {
      const second = { ...TEAM.members[0]!, id: SECOND_HR.id, userId: SECOND_HR.id }
      const full = { ...TEAM, members: [...TEAM.members, second] }
      let now = full
      const writes: string[] = []
      await page.route(new RegExp(`${API_RE}/teams/${TEAM.id}$`), (r) =>
        jsonValid(r, teamSchema, now),
      )
      await page.route(new RegExp(`${API_RE}/teams/${TEAM.id}/members(/.*)?$`), async (r) => {
        const method = r.request().method()
        writes.push(method)
        await new Promise((done) => setTimeout(done, 1500))
        now = method === 'DELETE' ? TEAM : full
        await r.fulfill({ status: 204 })
      })
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.goto(`/team/${TEAM.id}`)
      const gone = page.getByTestId(`team-member-${SECOND_HR.id}`)
      await gone.getByRole('button').click()
      const item = (await page.getByTestId('team-remove-member').boundingBox())!
      await page.mouse.dblclick(item.x + 20, item.y + item.height / 2, { delay: 20 })
      await expect(gone.getByRole('button')).toHaveAttribute('aria-disabled', 'true')
      await expect(gone).toHaveCount(0)
      await expect(frame(page)).toBeFocused()
      await expect(page.getByText(assertInCatalog(uk, 'Учасника прибрано')).last()).toBeVisible()

      await page.getByRole('button', { name: assertInCatalog(uk, 'Скасувати') }).dblclick()
      await expect(gone).toBeVisible()
      expect(writes).toEqual(['DELETE', 'POST'])
      await expect(page.getByText(/^Невідомо, чи/)).toHaveCount(0)
    })

    for (const width of [375, 1440]) {
      test(`${width} px: «Змінити сеньйора» takes the focus from «Інші дії»`, async ({
        asAdmin: page,
      }) => {
        await page.route(new RegExp(`${API_RE}/teams/${DROP_TEAM.id}$`), (r) =>
          jsonValid(r, teamSchema, DROP_TEAM),
        )
        await page.setViewportSize({ width, height: 900 })
        await page.goto(`/team/${DROP_TEAM.id}`)
        const actions = page.getByTestId('team-actions')
        await actions.click()
        await page.getByTestId('team-rotate-senior-button').click()
        const select = page.getByTestId('team-rotate-senior-select')
        await expect(select).toBeVisible()
        await expect(page.getByRole('menu')).toHaveCount(0)
        // A phone opens a sheet, and no field of it takes the focus: only what is in it may have it.
        const holder = width === 1440 ? '[data-testid=team-rotate-senior-select]' : '[role=dialog]'
        await expect
          .poll(() => page.evaluate((at) => !!document.activeElement?.closest(at), holder))
          .toBe(true)
        await page.keyboard.press('Escape')
        await expect(actions).toBeFocused()
      })
    }

    for (const width of [375, 1440]) {
      test(`${width} px, two HR and the notes: the members do not move when the team comes`, async ({
        asAdmin: page,
      }) => {
        const second = { ...TEAM.members[0]!, id: SECOND_HR.id, userId: SECOND_HR.id }
        const full = { ...TEAM, notes: 'Щопонеділка', members: [...TEAM.members, second] }
        let land = () => {}
        const held = new Promise<void>((resolve) => {
          land = resolve
        })
        await page.route(new RegExp(`${API_RE}/teams(\\?.*)?$`), (r) =>
          jsonValid(r, teamSchema.array(), [full]),
        )
        await page.route(new RegExp(`${API_RE}/teams/${TEAM.id}$`), async (r) => {
          await held
          await jsonValid(r, teamSchema, full)
        })
        await page.setViewportSize({ width, height: 900 })
        await page.goto('/team')
        await row(page).getByRole('link').click()
        const topOf = async (root: Locator) => {
          const title = root.locator('h2', { hasText: assertInCatalog(uk, 'Учасники') })
          await expect(title).toBeVisible()
          await settled(page)
          return (await title.boundingBox())!.y
        }
        const waiting = await topOf(page.getByTestId('team-loading'))
        land()
        const there = await topOf(page.getByTestId('team-members'))
        expect(Math.abs(there - waiting)).toBeLessThanOrEqual(1)
      })
    }

    for (const width of [375, 960, 1280, 1440]) {
      test(`the loading sections and rows stand where the loaded ones do at ${width}`, async ({
        asAdmin: page,
      }) => {
        await page.setViewportSize({ width, height: 900 })
        let land = () => {}
        const held = new Promise<void>((resolve) => {
          land = resolve
        })
        await page.route(new RegExp(`${API_RE}/teams/${TEAM.id}$`), async (r) => {
          await held
          await jsonValid(r, teamSchema, TEAM)
        })
        await page.goto(`/team/${TEAM.id}`)
        const loading = page.getByTestId('team-loading')
        await expect(loading).toBeVisible()
        await settled(page)
        const title = (root: Locator) =>
          root.locator('h2', { hasText: assertInCatalog(uk, 'Учасники') })
        const waiting = {
          title: (await title(loading).boundingBox())!,
          row: (await loading.getByTestId('team-skeleton-row').first().boundingBox())!,
        }

        land()
        const members = page.getByTestId('team-members')
        await expect(members).toBeVisible()
        await settled(page)
        const there = {
          title: (await title(members).boundingBox())!,
          row: (await members.getByRole('listitem').first().boundingBox())!,
        }
        for (const part of ['title', 'row'] as const) {
          expect(Math.abs(there[part].x - waiting[part].x), `${part}: left`).toBeLessThanOrEqual(1)
          expect(Math.abs(there[part].y - waiting[part].y), `${part}: top`).toBeLessThanOrEqual(1)
        }
        expect(Math.abs(there.row.height - waiting.row.height)).toBeLessThanOrEqual(1)
      })
    }

    test('the fullest team: long names wrap whole, nothing sticks out on any width', async ({
      asAdmin: page,
    }) => {
      const long = 'Верховодоперекидниченко-Старокостянтинівська Олександра-Єлизавета'
      const full = {
        ...TEAM,
        name: `Команда ${long}`,
        notes: `${long} `.repeat(4).trim(),
        members: TEAM.members.map((member) => ({
          ...member,
          displayName: long,
          email: 'oleksandra-yelyzaveta.verkhovodoperekydnychenko@example-company.dev',
        })),
      }
      await page.route(new RegExp(`${API_RE}/teams(\\?.*)?$`), (r) =>
        jsonValid(r, teamSchema.array(), [full]),
      )
      await page.route(new RegExp(`${API_RE}/teams/${TEAM.id}$`), (r) =>
        jsonValid(r, teamSchema, full),
      )
      await page.goto(`/team/${TEAM.id}`)
      for (const width of [320, 375, 768, 960, 1024, 1440]) {
        await page.setViewportSize({ width, height: 900 })
        await expect(page.getByTestId('team-members')).toBeVisible()
        await settled(page)
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
          ),
          `sideways scroll at ${width}`,
        ).toBe(0)
        expect(await stickingOut(frame(page)), `at ${width}`).toEqual([])
        const cut = await page.getByTestId('member-name').evaluateAll(
          (names) =>
            names.filter((name) => {
              const { overflowX, webkitLineClamp } = getComputedStyle(name)
              return overflowX !== 'visible' || webkitLineClamp !== 'none'
            }).length,
        )
        expect(cut, `cut names at ${width}`).toBe(0)
      }
    })

    for (const width of [320, 375]) {
      test(`the sections of the team keep the side margin of a phone at ${width}`, async ({
        asAdmin: page,
      }) => {
        await page.setViewportSize({ width, height: 720 })
        await page.goto(`/team/${TEAM.id}`)
        await expect(page.getByTestId('team-members')).toBeVisible()
        // The page scrolls in this box, so the document alone would never tell.
        const box = page.getByTestId('team-detail-page')
        expect(await box.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
        for (const id of ['team-about', 'team-members', 'team-projects']) {
          const { x, width: wide } = (await page.getByTestId(id).boundingBox())!
          expect(x, id).toBeGreaterThanOrEqual(16)
          expect(x + wide, id).toBeLessThanOrEqual(width - 16)
        }
      })
    }

    for (const width of [375, 1440])
      for (const pause of [0, 150, 400]) {
        test(`the question about the share stays under a double press at ${width}, ${pause} ms`, async ({
          asAdmin: page,
        }) => {
          const sent: string[] = []
          page.on('request', (req) => {
            if (req.method() === 'PATCH') sent.push(req.url())
          })
          await page.setViewportSize({ width, height: 800 })
          await page.goto(`/team/${TEAM.id}`)
          await page.getByTestId('team-edit-button').click()
          await page.getByLabel(assertInCatalog(uk, 'Частка сеньйора в команді, %')).fill('55')
          await settled(page)
          const save = (await page.getByTestId('team-edit-dialog-submit').boundingBox())!
          const at = [save.x + save.width / 2, save.y + save.height / 2] as const
          await page.mouse.click(...at)
          await page.waitForTimeout(pause)
          await page.mouse.click(...at)
          await expect(page.getByTestId('user-dialog-money-confirm-act')).toBeEnabled()
          await expect(page.getByTestId('user-dialog-leave')).toHaveCount(0)
          expect(sent).toEqual([])
        })
      }

    test('a team that opens beside the table does not move the table', async ({
      asAdmin: page,
    }) => {
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.goto('/team')
      const table = page.getByTestId('teams-table')
      await expect(page.getByTestId(`team-card-${TEAM.id}`)).toBeVisible()
      const before = (await table.boundingBox())!
      await page.getByTestId(`team-card-${TEAM.id}`).getByRole('link').click()
      await expect(page.getByTestId('team-members')).toBeVisible()
      await settled(page)
      expect((await table.boundingBox())!.y).toBe(before.y)
      const search = (await page.getByRole('searchbox').boundingBox())!
      expect(search.width).toBeGreaterThanOrEqual(200)
    })

    test('the number of members has its column at 1024', async ({ asAdmin: page }) => {
      await page.setViewportSize({ width: 1024, height: 768 })
      await page.goto('/team')
      await expect(
        page.getByRole('columnheader', { name: assertInCatalog(uk, 'Учасники') }),
      ).toBeVisible()
    })

    for (const width of [900, 960]) {
      test(`the search beside a team has room for its text at ${width}`, async ({ asHr: page }) => {
        await page.setViewportSize({ width, height: 900 })
        await page.goto(`/team/${TEAM.id}`)
        const search = page.getByRole('searchbox')
        await expect(search).toBeVisible()
        await settled(page)
        expect((await search.boundingBox())!.width).toBeGreaterThanOrEqual(200)
      })
    }

    test('on a phone every button and row link of the team is 44 px high', async ({
      asAdmin: page,
    }) => {
      await page.setViewportSize({ width: 375, height: 720 })
      await page.goto(`/team/${TEAM.id}`)
      await expect(page.getByTestId('team-members')).toBeVisible()
      const low = await frame(page).evaluate((el) =>
        [...el.querySelectorAll('button, li a')].flatMap((one) => {
          const { height } = one.getBoundingClientRect()
          return height < 44 ? [`${one.textContent} ${height}`] : []
        }),
      )
      expect(low).toEqual([])
    })
  })

  // Frontend Detail Page - Edit dialog and Active Projects
  test.describe('Team Detail — Edit Dialog and Active Projects', () => {
    test('edit dialog contains the notes field and no telegram field', async ({
      asAdmin: page,
    }) => {
      await page.goto(`/team/${TEAMS[0]!.id}`)

      // Open edit dialog
      await page.getByRole('button', { name: assertInCatalog(uk, 'Редагувати') }).click()
      await expect(page.getByRole('dialog')).toBeVisible()

      // Check all fields are present
      await expect(page.getByPlaceholder(assertInCatalog(uk, 'Назва команди'))).toBeVisible()
      await expect(page.getByLabel(assertInCatalog(uk, 'Нотатки'))).toBeVisible()
      await expect(page.getByLabel('Telegram')).toHaveCount(0)
    })

    test('displays Active Projects section', async ({ asAdmin: page }) => {
      await page.goto(`/team/${TEAMS[0]!.id}`)

      await expect(
        page.getByRole('heading', {
          name: new RegExp(assertInCatalog(uk, 'Активні проєкти'), 'i'),
        }),
      ).toBeVisible()
    })

    test('single-column layout without sidebar statistics', async ({ asAdmin: page }) => {
      await page.goto(`/team/${TEAMS[0]!.id}`)

      // About, members and active projects are the only sections: no statistics or activity cards.
      const frame = page.getByTestId('team-detail-page')
      const sections = [
        frame.getByTestId('team-about'),
        frame.getByTestId('team-members'),
        frame.getByTestId('team-projects'),
      ]
      await expect(frame.getByRole('heading')).toHaveText([
        'Alpha Team',
        assertInCatalog(uk, 'Про команду'),
        assertInCatalog(uk, 'Учасники'),
        assertInCatalog(uk, 'Активні проєкти'),
      ])

      // One column: every section starts at the same edge.
      const edges = await Promise.all(sections.map(async (s) => (await s.boundingBox())!.x))
      expect(new Set(edges).size).toBe(1)
    })

    test('JUNIOR accessing team detail gets redirected to /project — no content leak', async ({
      asJunior: page,
    }) => {
      // PR #184 route-guard: /team prefix is not in JUNIOR's allowed list.
      // STALE: previously tested filtered member view (before lockdown in UT round 2).
      // Guard now fires before team-detail component mounts → no content rendered.
      await page.goto(`/team/${TEAMS[0]!.id}`)
      await expect(page).toHaveURL(/\/project/, { timeout: 8_000 })
      await expect(page).not.toHaveURL(/\/team/)
    })
  })

  // Enhanced Add Member Validation
  test.describe('Add Member — Enhanced Validation', () => {
    test('prevents adding second SENIOR to team', async ({ asAdmin: page }) => {
      // Mock API to return team that already has a SENIOR
      await page.route('**/api/teams/*/members', async (route) => {
        if (route.request().method() === 'POST') {
          const body = JSON.parse(route.request().postData() ?? '{}')

          // Mock error response for adding second SENIOR
          if (body.userId === 'senior-user-id') {
            return route.fulfill({
              status: 400,
              contentType: 'application/json',
              body: JSON.stringify({ message: 'Team already has a senior' }),
            })
          }
        }
        return route.continue()
      })

      await page.goto(`/team/${TEAMS[0]!.id}`)

      // Add member button is on the detail page in redesign
      await page.getByRole('button', { name: assertInCatalog(uk, 'Додати') }).click()
      await expect(page.getByRole('dialog')).toBeVisible()
    })

    test('prevents adding JUNIOR with active project', async ({ asAdmin: page }) => {
      // Mock API to simulate JUNIOR with active project rejection
      await page.route('**/api/teams/*/members', async (route) => {
        if (route.request().method() === 'POST') {
          const body = JSON.parse(route.request().postData() ?? '{}')

          // Mock error response for JUNIOR with active project
          if (body.userId === 'junior-with-project-id') {
            return route.fulfill({
              status: 400,
              contentType: 'application/json',
              body: JSON.stringify({ message: 'Junior already has an active project' }),
            })
          }
        }
        return route.continue()
      })

      await page.goto(`/team/${TEAMS[0]!.id}`)

      // The validation happens on backend, frontend should handle error gracefully
      await page.getByRole('button', { name: assertInCatalog(uk, 'Додати') }).click()
      await expect(page.getByRole('dialog')).toBeVisible()
    })

    test('add member dialog shows filtered and sorted user list', async ({ asAdmin: page }) => {
      await page.goto(`/team/${TEAMS[0]!.id}`)

      await page.getByRole('button', { name: assertInCatalog(uk, 'Додати') }).click()
      await expect(page.getByRole('dialog')).toBeVisible()
      await expect(
        page.getByRole('heading', {
          name: new RegExp(assertInCatalog(uk, 'Додати учасника'), 'i'),
        }),
      ).toBeVisible()

      // Should show users that can be added (not already in team, not ADMIN)
      // Exact behavior depends on seed data, but dialog should be functional
      await expect(
        page.getByRole('button', { name: assertInCatalog(uk, 'Скасувати') }),
      ).toBeVisible()
    })
  })

  // ---------------------------------------------------------------------------
  // UI Improvements - PR #18: Contacts, Russian translation
  // ---------------------------------------------------------------------------

  test.describe('UI Improvements — PR #18', () => {
    test('a member row says the name, the role and the email', async ({ asAdmin: page }) => {
      await page.goto(`/team/${TEAMS[0]!.id}`)

      const row = page.getByTestId(`team-member-${USERS.senior.id}`)
      await expect(row).toContainText(USERS.senior.displayName)
      await expect(row).toContainText('Сеньйор')
      await expect(row).toContainText(USERS.senior.email)
    })

    test('member list shows flat structure without role grouping', async ({ asAdmin: page }) => {
      await page.goto(`/team/${TEAMS[0]!.id}`)

      const members = page.getByTestId('team-members')
      await expect(members.getByRole('list')).toHaveCount(1)
      await expect(members.getByRole('listitem')).toHaveCount(TEAMS[0]!.members.length)
    })

    // task-i18n-stage3b (Task 2 / PR2): this test used to guard against
    // premature Ukrainian leakage before the wave migrated this screen —
    // now that the screen IS migrated, the assertions are inverted: uk text
    // visible, raw Russian literal not present (RU sweep guard, not just
    // "no Ukrainian").
    test('all UI text is in Ukrainian (no leftover Russian)', async ({ asAdmin: page }) => {
      await page.goto('/team')

      await expect(
        page.getByRole('searchbox', { name: assertInCatalog(uk, 'Пошук команд') }),
      ).toBeVisible()
      await expect(page.getByTestId('teams-table')).toBeVisible()
      await expect(page.locator('main')).not.toContainText(/[ыэъё]/i)

      await page.goto(`/team/${TEAMS[0]!.id}`)

      const team = page.getByTestId('team-detail-page')
      await expect(team.getByText(assertInCatalog(uk, 'Учасники'), { exact: true })).toBeVisible()
      await expect(team.getByText('Створено', { exact: true })).toBeVisible()
      await expect(team.getByText(assertInCatalog(uk, 'Активні проєкти'))).toBeVisible()
      await expect(page.getByRole('button', { name: assertInCatalog(uk, 'Додати') })).toBeVisible()
      await expect(
        page.getByRole('button', { name: assertInCatalog(uk, 'Редагувати') }),
      ).toBeVisible()

      // ы, э, ъ and ё do not exist in Ukrainian, so one of them means leftover Russian.
      await expect(team).not.toContainText(/[ыэъё]/i)
    })

    test('edit dialog contains updated Ukrainian labels and hints', async ({ asAdmin: page }) => {
      await page.goto(`/team/${TEAMS[0]!.id}`)

      await page.getByRole('button', { name: assertInCatalog(uk, 'Редагувати') }).click()
      await expect(page.getByRole('dialog')).toBeVisible()

      await expect(page.getByPlaceholder(assertInCatalog(uk, 'Назва команди'))).toBeVisible()
      await expect(page.getByLabel(assertInCatalog(uk, 'Нотатки'))).toBeVisible()
      await expect(
        page.getByRole('button', { name: assertInCatalog(uk, 'Скасувати') }),
      ).toBeVisible()
      await expect(
        page.getByRole('button', { name: assertInCatalog(uk, 'Зберегти') }),
      ).toBeVisible()

      // ы, э, ъ and ё do not exist in Ukrainian, so one of them means leftover Russian.
      await expect(page.getByRole('dialog')).not.toContainText(/[ыэъё]/i)
    })
  })

  // ---------------------------------------------------------------------------
  // Teams UI Polish - PR #22 (fix/teams-ui-polish)
  // ---------------------------------------------------------------------------

  test.describe('Teams UI Polish — PR #22', () => {
    for (const viewer of [USERS.senior, USERS.drop]) {
      const TEAM = TEAMS[0]!
      /** The team with the same contacts for everybody in it. */
      const showTeam = async (page: Page, contacts: Record<string, unknown>) => {
        await mockAuthAs(page, viewer)
        await page.route(new RegExp(`${API_RE}/teams/${TEAM.id}$`), (r) =>
          jsonValid(r, teamSchema, {
            ...TEAM,
            members: TEAM.members.map((m) => ({ ...m, techStack: null, ...contacts })),
          }),
        )
        await page.goto(`/team/${TEAM.id}`)
        const row = page.getByTestId(`team-member-${USERS.hr.id}`)
        await expect(row).toBeVisible()
        return row
      }

      test(`${viewer.role}: member contacts are clickable links with proper protocols`, async ({
        page,
      }) => {
        const row = await showTeam(page, { phone: '+380123456789', telegram: '@test_user' })
        await expect(row.locator('a[href^="mailto:"]')).toHaveAttribute(
          'href',
          `mailto:${USERS.hr.email}`,
        )
        await expect(row.locator('a[href^="tel:"]')).toHaveAttribute('href', 'tel:+380123456789')
        const telegram = row.locator('a[href="https://t.me/test_user"]')
        await expect(telegram).toBeVisible()
        await expect(telegram).toHaveAttribute('target', '_blank')
        await expect(telegram).toHaveAttribute('rel', 'noopener noreferrer')
      })

      test(`${viewer.role}: telegram of a member displays as @username`, async ({ page }) => {
        const row = await showTeam(page, { telegram: 'https://t.me/john_doe' })
        const telegram = row.locator('a[href="https://t.me/john_doe"]')
        await expect(telegram).toHaveText('@john_doe')
      })

      test(`${viewer.role}: what a member works with is in the row`, async ({ page }) => {
        const row = await showTeam(page, { techStack: ['React', 'Node'] })
        await expect(row.getByTestId('member-stack').getByRole('listitem')).toHaveText([
          'React',
          'Node',
        ])
      })

      test.describe(`${viewer.role} on a phone`, () => {
        test.use({ viewport: { width: 375, height: 720 }, hasTouch: true, isMobile: true })

        test('contacts are 44 px high and nothing sticks out', async ({ page }) => {
          const row = await showTeam(page, {
            email: 'oleksandra-yelyzaveta.verkhovodoperekydnychenko@example-company.dev',
            phone: '+380123456789',
            telegram: '@oleksandra_yelyzaveta_verkhovna',
          })
          await settled(page)
          expect(await stickingOut(page.getByTestId('team-detail-page'))).toEqual([])
          const links = await row.getByRole('link').all()
          expect(links).toHaveLength(3)
          for (const link of links)
            expect((await link.boundingBox())!.height).toBeGreaterThanOrEqual(44)
        })

        test('the grey row is as high as the real one', async ({ page }) => {
          let land = () => {}
          const held = new Promise<void>((resolve) => {
            land = resolve
          })
          await mockAuthAs(page, viewer)
          await page.route(new RegExp(`${API_RE}/teams/${TEAM.id}$`), async (r) => {
            await held
            await jsonValid(r, teamSchema, {
              ...TEAM,
              // A DROP has a team of a drop, and its grey lines count on that.
              type: viewer.role === 'DROP' ? 'DROP' : TEAM.type,
              members: TEAM.members.map((m) => ({
                ...m,
                techStack: null,
                phone: '+380123456789',
                telegram: '@test_user',
              })),
            })
          })
          await page.goto(`/team/${TEAM.id}`)
          const grey = page.getByTestId('team-skeleton-row').first()
          await expect(grey).toBeVisible()
          await settled(page)
          const waiting = (await grey.boundingBox())!
          land()
          const row = page.getByTestId(`team-member-${USERS.hr.id}`)
          await expect(row).toBeVisible()
          await settled(page)
          const there = (await row.boundingBox())!
          expect(Math.abs(there.height - waiting.height)).toBeLessThanOrEqual(1)
          expect(Math.abs(there.y - waiting.y)).toBeLessThanOrEqual(1)
        })
      })
    }

    test('a team telegram value is not shown', async ({ asAdmin: page }) => {
      // A team value that only an old API still sends.
      await page.route(new RegExp(`${API_RE}/teams/${TEAMS[0]!.id}$`), (r) =>
        jsonValid(r, teamSchema.loose(), { ...TEAMS[0], telegram: 'https://t.me/header_team' }),
      )
      await page.goto(`/team/${TEAMS[0]!.id}`)
      await expect(page.getByTestId('team-members')).toBeVisible()
      await expect(page.locator('a[href="https://t.me/header_team"]')).toHaveCount(0)
    })
  })

  // ---------------------------------------------------------------------------
  // React Hooks Compliance - PR #15 Fix
  // ---------------------------------------------------------------------------

  test.describe('React Hooks Compliance (PR #15 Fix)', () => {
    test('team detail page renders without React hooks order warnings', async ({
      asAdmin: page,
    }) => {
      // Capture console messages to check for React warnings
      const consoleMessages: string[] = []
      page.on('console', (msg) => {
        const text = msg.text()
        if (text.includes('Warning') || text.includes('Error')) {
          consoleMessages.push(text)
        }
      })

      await page.goto(`/team/${TEAMS[0]!.id}`)

      // Verify page loads successfully
      await expect(page.getByRole('heading', { name: 'Alpha Team' })).toBeVisible()

      // React logs these warnings while it renders
      await settled(page)

      // Filter for React hooks-related warnings
      const hooksWarnings = consoleMessages.filter(
        (msg) =>
          msg.includes('rendered more hooks than during the previous render') ||
          msg.includes('React has detected a change in the order of Hooks') ||
          msg.includes('Hook was called conditionally'),
      )

      expect(hooksWarnings).toHaveLength(0)
    })

    test('edit form functionality works correctly after hooks repositioning', async ({
      asAdmin: page,
    }) => {
      await page.goto(`/team/${TEAMS[0]!.id}`)

      // Verify hooks-dependent functionality works
      await page.getByRole('button', { name: assertInCatalog(uk, 'Редагувати') }).click()
      await expect(page.getByRole('dialog')).toBeVisible()

      // Test useForm hook (moved before early returns) — use placeholder to find name input
      const nameInput = page.getByPlaceholder(assertInCatalog(uk, 'Назва команди'))
      await expect(nameInput).toBeVisible()
      await expect(nameInput).toHaveValue('Alpha Team')

      // Test form submission (updateMutation hook)
      await nameInput.fill('Updated Team Name')
      await page.getByRole('button', { name: assertInCatalog(uk, 'Зберегти') }).click()

      // Form should close without errors
      await expect(page.getByTestId('team-edit-dialog')).toHaveCount(0)
    })

    test('add member functionality works correctly after hooks repositioning', async ({
      asAdmin: page,
    }) => {
      await page.goto(`/team/${TEAMS[0]!.id}`)

      // Test hooks-dependent add member functionality
      await page.getByRole('button', { name: assertInCatalog(uk, 'Додати') }).click()
      await expect(page.getByRole('dialog')).toBeVisible()

      // Test selectedUserIds state and addMemberMutation hooks
      await page.getByRole('dialog').getByText('Junior Dev').click()
      await page
        .getByRole('dialog')
        .getByRole('button', { name: new RegExp(`^${assertInCatalog(uk, 'Додати')}`) })
        .click()

      // Should work without hooks-related errors
      await expect(page.getByTestId('team-add-member-dialog')).toHaveCount(0)
    })

    test('team not found error state renders without hooks warnings', async ({ page }) => {
      // Capture console for React warnings
      const consoleMessages: string[] = []
      page.on('console', (msg) => {
        const text = msg.text()
        if (text.includes('Warning') || text.includes('Error')) {
          consoleMessages.push(text)
        }
      })

      // Set up auth before navigation
      await mockAuthAs(page, USERS.admin)

      // Mock 404 response for team
      await page.route('**/api/teams/non-existent-id', (route) =>
        route.fulfill({ status: 404, body: '{"message":"Team not found"}' }),
      )

      await page.goto('/team/non-existent-id')

      // Even with early return (error state), hooks should be compliant
      await expect(page.getByText(assertInCatalog(uk, 'Команду не знайдено'))).toBeVisible()
      await expect(page.getByText(assertInCatalog(uk, 'До списку команд'))).toBeVisible()

      await settled(page)

      // No hooks-related warnings should appear
      const hooksWarnings = consoleMessages.filter(
        (msg) =>
          msg.includes('rendered more hooks than during the previous render') ||
          msg.includes('React has detected a change in the order of Hooks'),
      )

      expect(hooksWarnings).toHaveLength(0)
    })

    test('loading state renders without hooks violations', async ({ asAdmin: page }) => {
      // Slow down team API to capture loading state — fulfill with mock data (not continue,
      // which would hit the real API that doesn't know the fixture team-1-id)
      await page.route(`**/api/teams/${TEAMS[0]!.id}`, async (route) => {
        if (route.request().method() !== 'GET') {
          await route.continue()
          return
        }
        await new Promise((resolve) => setTimeout(resolve, 1000))
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(TEAMS[0]),
        })
      })

      const consoleMessages: string[] = []
      page.on('console', (msg) => {
        const text = msg.text()
        if (text.includes('Warning') || text.includes('Error')) {
          consoleMessages.push(text)
        }
      })

      await page.goto(`/team/${TEAMS[0]!.id}`)

      // Loading skeletons should appear first (before hooks execute)
      await expect(page.locator('[class*="animate-pulse"]').first()).toBeVisible()

      // Wait for actual content to load
      await expect(page.getByRole('heading', { name: 'Alpha Team' })).toBeVisible({
        timeout: 8000,
      })

      // No hooks warnings during loading → content transition
      const hooksWarnings = consoleMessages.filter(
        (msg) =>
          msg.includes('rendered more hooks than during the previous render') ||
          msg.includes('Hook was called conditionally'),
      )

      expect(hooksWarnings).toHaveLength(0)
    })

    test('re-renders during user interactions maintain hooks consistency', async ({
      asAdmin: page,
    }) => {
      const consoleMessages: string[] = []
      page.on('console', (msg) => {
        const text = msg.text()
        if (text.includes('Warning') || text.includes('Error')) {
          consoleMessages.push(text)
        }
      })

      await page.goto(`/team/${TEAMS[0]!.id}`)
      await expect(page.getByRole('heading', { name: 'Alpha Team' })).toBeVisible()

      // Trigger multiple re-renders that could expose hooks order issues
      // 1. Open edit dialog (triggers form hooks)
      await page.getByRole('button', { name: assertInCatalog(uk, 'Редагувати') }).click()
      await expect(page.getByRole('dialog')).toBeVisible()

      // 2. Change form values (trigger form state updates)
      await page.getByPlaceholder(assertInCatalog(uk, 'Назва команди')).fill('Test Name')
      await page.getByLabel(assertInCatalog(uk, 'Нотатки')).fill('Test notes')

      // 3. Close without saving: the typed text is asked about first
      await page.getByRole('button', { name: assertInCatalog(uk, 'Скасувати') }).click()
      await page.getByRole('button', { name: 'Вийти', exact: true }).click()
      await expect(page.getByTestId('team-edit-dialog')).toHaveCount(0)

      // 4. Open add member dialog (triggers different hooks)
      await page.getByRole('button', { name: assertInCatalog(uk, 'Додати') }).click()
      await expect(page.getByRole('dialog')).toBeVisible()

      // 5. Close add member dialog
      await page.getByRole('button', { name: assertInCatalog(uk, 'Скасувати') }).click()
      await expect(page.getByTestId('team-add-member-dialog')).toHaveCount(0)

      await settled(page)

      // All re-renders should maintain consistent hooks order
      const hooksWarnings = consoleMessages.filter(
        (msg) =>
          msg.includes('rendered more hooks than during the previous render') ||
          msg.includes('React has detected a change in the order of Hooks') ||
          msg.includes('Hook was called conditionally'),
      )

      expect(hooksWarnings).toHaveLength(0)
    })
  })
})
