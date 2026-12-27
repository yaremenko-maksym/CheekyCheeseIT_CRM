/**
 * profile-self-edit.spec.ts
 *
 * /profile: the owner edits one section at a time. Mock-based (no live server needed): GET /users/me
 * answers `buildSelfView`, PATCH /users/me the mock's 200. Nothing is sent before «Зберегти».
 */

import type { Page, Request } from '@playwright/test'
import { test, expect, USERS, mockAuthAs, buildSelfView, API_GLOB } from './fixtures'
import { loadMessages, assertInCatalog } from '../fixtures/catalog'
import { keepSelfWrites } from './fixtures/kept-writes'
import { jsonValid } from './fixtures/route-helpers'
import { documentSchema } from '../../../packages/shared/src/schemas/documents'
import { employeeContractSchema } from '../../../packages/shared/src/schemas/employee-contracts'

let uk: Record<string, string>
test.beforeAll(async () => {
  uk = await loadMessages('uk')
})

const isPatchMe = (req: Request) => /\/users\/me$/.test(req.url()) && req.method() === 'PATCH'

async function editContacts(page: Page, name: string, open = () => page.goto('/profile')) {
  await open()
  await expect(page.getByRole('heading', { name })).toBeVisible()
  await page.getByRole('button', { name: assertInCatalog(uk, 'Змінити контакти') }).click()
  await expect(
    page.getByRole('dialog', { name: assertInCatalog(uk, 'Редагувати свій профіль') }),
  ).toBeVisible()
}

test.describe('Profile self-edit: one section at a time', () => {
  test('Telegram goes alone on «Зберегти», is named and comes back with one write', async ({
    page,
  }) => {
    const sent: unknown[] = []
    page.on('request', (req) => {
      if (isPatchMe(req)) sent.push(req.postDataJSON())
    })
    await mockAuthAs(page, USERS.junior)
    await keepSelfWrites(page, USERS.junior)
    await editContacts(page, 'Junior Dev')
    const before = await page.getByLabel('Telegram').inputValue()
    await page.getByLabel('Telegram').fill('@e2e_test_handle')
    await page.getByTestId('section-edit-save').click()

    await expect(page.getByText(assertInCatalog(uk, 'Telegram збережено')).last()).toBeVisible()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    expect(sent).toEqual([{ telegram: '@e2e_test_handle' }])

    await page.getByRole('button', { name: assertInCatalog(uk, 'Скасувати') }).click()
    await expect(
      page.getByText(assertInCatalog(uk, 'Попереднє значення повернуто')).last(),
    ).toBeVisible()
    expect(sent).toEqual([{ telegram: '@e2e_test_handle' }, { telegram: before || null }])
  })

  test('clearing Telegram sends null', async ({ page }) => {
    await mockAuthAs(page, USERS.senior)
    await editContacts(page, 'Senior Dev')
    await page.getByLabel('Telegram').clear()
    const patched = page.waitForRequest(isPatchMe)
    await page.getByTestId('section-edit-save').click()
    expect((await patched).postDataJSON()).toEqual({ telegram: null })
  })

  test('the name goes alone', async ({ page }) => {
    await mockAuthAs(page, USERS.admin)
    await editContacts(page, 'Admin User')
    await page.getByLabel(assertInCatalog(uk, 'Ім’я та прізвище')).fill('Admin Updated')
    const patched = page.waitForRequest(isPatchMe)
    await page.getByTestId('section-edit-save').click()
    expect((await patched).postDataJSON()).toEqual({ displayName: 'Admin Updated' })
  })

  test('a failed save stays in the form with what was typed', async ({ page }) => {
    await mockAuthAs(page, USERS.admin)
    await page.route(`${API_GLOB}/users/me`, (r) =>
      r.request().method() === 'PATCH'
        ? r.fulfill({
            status: 400,
            contentType: 'application/json',
            body: '{"message":"refused"}',
          })
        : r.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify(buildSelfView(USERS.admin)),
          }),
    )
    await editContacts(page, 'Admin User')
    await page.getByLabel('Telegram').fill('@kept_handle')
    await page.getByTestId('section-edit-save').click()
    await expect(page.getByTestId('section-edit-error')).toBeVisible()
    await expect(page.getByLabel('Telegram')).toHaveValue('@kept_handle')
  })

  test('typed input asks before the page is left', async ({ page }) => {
    await mockAuthAs(page, USERS.junior)
    // By a link: Back from a page opened by its address leaves the app, and there nothing can ask.
    await page.goto('/')
    await editContacts(page, 'Junior Dev', async () => {
      await page.getByTestId('header-user-menu-trigger').click()
      await page.getByTestId('header-user-menu-profile').click()
      return null
    })
    await page.getByLabel('Telegram').fill('@not_saved')
    await page.goBack()
    const question = page.getByText(assertInCatalog(uk, 'Вийти без збереження?'))
    await expect(question).toBeVisible()
    await expect(page.getByTestId('user-dialog-leave-act')).toBeEnabled()
    await page.getByRole('button', { name: assertInCatalog(uk, 'Залишитися') }).click()
    await expect(question).toHaveCount(0)
    await expect(page.getByLabel('Telegram')).toHaveValue('@not_saved')
    await expect(page).toHaveURL(/\/profile/)
  })

  // The browser's Back moves only `?tab=` here: the page stays, the section with the form does not.
  test('typed input asks before Back opens another section', async ({ page }) => {
    await mockAuthAs(page, USERS.junior)
    await page.goto('/profile?tab=requisites')
    await page
      .getByRole('button', { name: assertInCatalog(uk, 'Огляд'), exact: true })
      .first()
      .click()
    await page.getByRole('button', { name: assertInCatalog(uk, 'Змінити контакти') }).click()
    await page.getByLabel('Telegram').fill('@not_saved')
    await page.goBack()
    const question = page.getByText(assertInCatalog(uk, 'Вийти без збереження?'))
    await expect(question).toBeVisible()
    await expect(page.getByTestId('user-dialog-leave-act')).toBeEnabled()
    await page.getByRole('button', { name: assertInCatalog(uk, 'Залишитися') }).click()
    await expect(page.getByLabel('Telegram')).toHaveValue('@not_saved')
    await expect(page).toHaveURL(/tab=overview/)
  })

  test('without a connection a save is refused, and nothing goes after it is back', async ({
    page,
    context,
  }) => {
    const sent: unknown[] = []
    page.on('request', (req) => {
      if (isPatchMe(req)) sent.push(req.postDataJSON())
    })
    await mockAuthAs(page, USERS.junior)
    await editContacts(page, 'Junior Dev')
    await page.getByLabel('Telegram').fill('@e2e_test_handle')
    await context.setOffline(true)
    await page.getByTestId('section-edit-save').click()
    const refusal = assertInCatalog(
      uk,
      'Немає з’єднання, нічого не надіслано. Спробуйте ще раз, коли воно з’явиться.',
    )
    await expect(page.getByTestId('section-edit-error')).toContainText(refusal)
    await context.setOffline(false)
    await expect(page.getByTestId('profile-offline')).toHaveCount(0)
    expect(sent).toEqual([])
    await page.getByTestId('section-edit-save').click()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    expect(sent).toEqual([{ telegram: '@e2e_test_handle' }])
  })

  test('the avatar: the dialog closes at once, the pill shows the upload, then the avatar is set', async ({
    page,
  }) => {
    await mockAuthAs(page, USERS.junior)
    let finishUpload: () => void = () => {}
    const allowed = new Promise<void>((resolve) => (finishUpload = resolve))
    const DOC_ID = 'd0000000-0000-4000-8000-000000000001'
    await page.route(`${API_GLOB}/documents`, async (r) => {
      if (r.request().method() !== 'POST') return r.fallback()
      await allowed
      return jsonValid(r, documentSchema, {
        id: DOC_ID,
        ownerId: USERS.junior.id,
        projectId: null,
        category: 'AVATAR',
        name: 'avatar.jpg',
        originalName: 'avatar.jpg',
        thumbnailS3Key: null,
        sizeBytes: 1024,
        mimeType: 'image/jpeg',
        uploadedBy: USERS.junior.id,
        uploadedByDisplayName: USERS.junior.displayName,
        deletedAt: null,
        deletedBy: null,
        createdAt: '2026-12-24T10:00:00.000Z',
      })
    })
    await page.goto('/profile')
    await page.getByRole('button', { name: assertInCatalog(uk, 'Змінити аватар') }).click()
    // Any real picture: the cropper has to decode it.
    const picture = await page.screenshot({ clip: { x: 0, y: 0, width: 200, height: 200 } })
    await page
      .getByTestId('avatar-file-input')
      .setInputFiles({ name: 'me.png', mimeType: 'image/png', buffer: picture })
    await page.getByRole('button', { name: assertInCatalog(uk, 'Зберегти') }).click()

    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(page.getByTestId('upload-pill')).toBeVisible()
    const patched = page.waitForRequest(isPatchMe)
    finishUpload()
    expect((await patched).postDataJSON()).toEqual({ avatarDocumentId: DOC_ID })
    await expect(page.getByText(assertInCatalog(uk, 'Аватар оновлено')).last()).toBeVisible()
    await expect(page.getByTestId('upload-pill')).toHaveCount(0)
  })

  for (const width of [320, 375])
    test(`${width} px: the buttons of the avatar dialog stand apart, the main one on top`, async ({
      asJunior: page,
    }) => {
      await page.setViewportSize({ width, height: 720 })
      await page.goto('/profile')
      await page.getByRole('button', { name: assertInCatalog(uk, 'Змінити аватар') }).click()
      await page.getByRole('button', { name: assertInCatalog(uk, 'Вказати посилання') }).click()
      const dialog = page.getByRole('dialog')
      const button = (name: string) =>
        dialog.getByRole('button', { name: assertInCatalog(uk, name), exact: true })
      await expect(button('Продовжити')).toBeVisible()
      // Both at one moment: the sheet may still move.
      const [main, back] = await dialog.evaluate(
        (_, both) => both.map((el) => (el as Element).getBoundingClientRect().toJSON() as DOMRect),
        await Promise.all(
          ['Продовжити', 'Назад'].map(async (name) => (await button(name).elementHandle())!),
        ),
      )
      expect(back!.top - main!.bottom).toBeCloseTo(8, 0)
      expect([main!.width, back!.width]).toEqual([width - 32, width - 32])
      expect([main!.height, back!.height]).toEqual([44, 44])
    })

  test('the contract of another person: the page never scrolls sideways', async ({ page }) => {
    await mockAuthAs(page, USERS.admin)
    await page.route(new RegExp(`/api/users/${USERS.junior.id}/contract$`), (r) =>
      jsonValid(r, employeeContractSchema, {
        id: 'ac000001-0000-4000-8000-000000000001',
        userId: USERS.junior.id,
        sourceTemplateId: 'ac000001-0000-4000-8000-000000000002',
        bodyMarkdown: `# Договір\n\n${'дуже довгий рядок '.repeat(20)}\n\n${'безпробілів'.repeat(30)}`,
        status: 'DRAFT',
        signedContractId: null,
        createdByUserId: USERS.admin.id,
        customValues: {},
        createdAt: '2026-06-05T00:00:00.000Z',
        updatedAt: '2026-06-05T00:00:00.000Z',
      }),
    )
    await page.setViewportSize({ width: 320, height: 900 })
    await page.goto(`/profile/${USERS.junior.id}?tab=contract`)
    await expect(page.locator('.cm-content')).toBeVisible()
    for (const width of [320, 375, 640, 768, 900, 1024, 1100, 1200, 1280, 1440]) {
      await page.setViewportSize({ width, height: 900 })
      await expect
        .poll(
          () =>
            page.evaluate(() =>
              Math.max(
                ...[document.documentElement, document.querySelector('main')!].map(
                  (el) => el.scrollWidth - el.clientWidth,
                ),
              ),
            ),
          { message: `sideways at ${width}` },
        )
        .toBe(0)
    }
  })

  // Plan level: the page asks for each thing once, a save sends one write, a breakpoint asks nothing.
  test('no request twice on load and on a save; a breakpoint change asks nothing', async ({
    page,
  }) => {
    const asked: string[] = []
    page.on('request', (req) => {
      const url = new URL(req.url())
      if (url.pathname.includes('/api/')) asked.push(`${req.method()} ${url.pathname}${url.search}`)
    })
    await page.setViewportSize({ width: 1440, height: 900 })
    await mockAuthAs(page, USERS.junior)
    await page.goto('/profile')
    await expect(page.getByRole('heading', { name: 'Junior Dev' })).toBeVisible()
    await page.waitForLoadState('networkidle')
    const loaded = asked.filter((one) => /\/users\/|\/profile/.test(one))
    expect(loaded.length).toBeGreaterThan(0)
    expect(loaded).toEqual([...new Set(loaded)])

    asked.length = 0
    for (const width of [768, 375, 1024, 1440]) {
      await page.setViewportSize({ width, height: 900 })
      await expect(page.getByRole('heading', { name: 'Junior Dev' })).toBeVisible()
    }
    await page.waitForLoadState('networkidle')
    expect(asked).toEqual([])

    await page.getByRole('button', { name: assertInCatalog(uk, 'Змінити контакти') }).click()
    await page.getByLabel('Telegram').fill('@only_once')
    await page.getByTestId('section-edit-save').dblclick()
    await expect(page.getByText(assertInCatalog(uk, 'Telegram збережено')).last()).toBeVisible()
    expect(asked.filter((one) => one.startsWith('PATCH'))).toHaveLength(1)
  })

  test('overview tab is visible by default on /profile', async ({ asJunior: page }) => {
    await page.goto('/profile')
    await expect(page.getByRole('heading', { name: 'Junior Dev' })).toBeVisible()
    // The sections are plain buttons; the overview is the one that is open.
    const ukOverview = await loadMessages('uk')
    await expect(
      page.getByRole('button', { name: assertInCatalog(ukOverview, 'Огляд') }),
    ).toBeVisible()
    await expect(page.getByTestId('profile-contacts')).toBeVisible()
    await expect(page.getByTestId('profile-edit-contacts')).toBeVisible()
  })

  test('requisites tab activates via ?tab=requisites search param', async ({ page }) => {
    await mockAuthAs(page, USERS.junior)
    await page.goto('/profile?tab=requisites')
    await expect(page.getByRole('heading', { name: 'Junior Dev' })).toBeVisible()
    // Target the heading: the section list names it too.
    const ukReq = await loadMessages('uk')
    await expect(
      page.getByRole('heading', { name: assertInCatalog(ukReq, 'Реквізити для виплат') }),
    ).toBeVisible()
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
