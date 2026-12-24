import type { Page, Route } from '@playwright/test'
import { test, expect, PROJECTS, USERS, mockAuthAs, API_GLOB, API_RE } from './fixtures'
import { onEveryWidth } from './fixtures/screen-check'
import { loadMessages, assertInCatalog } from '../fixtures/catalog'
import { expectNoDuplicates, recordNetwork } from '../fixtures/network-log'

let uk: Awaited<ReturnType<typeof loadMessages>>
test.beforeAll(async () => {
  uk = await loadMessages('uk')
})

test.describe('Projects page', () => {
  // ---------------------------------------------------------------------------
  // Page load & basic rendering
  // ---------------------------------------------------------------------------

  test.describe('Rendering', () => {
    test('shows project cards with name, company, rate', async ({ asAdmin: page }) => {
      await page.goto('/projects')
      await expect(page.getByText('AI Platform v2')).toBeVisible()
      await expect(page.getByText('TechCorp AI')).toBeVisible()
      // Round 5: EdTech Portal is now an archived fixture — hidden from the
      // default view. Archive-tab visibility is covered by the Filters suite.
      // Rate rendered via toLocaleString() — match formatted number pattern
      await expect(page.getByText(/5[,.\s]?000\s*USDT/)).toBeVisible()
      await expect(page.getByText('EdTech Portal')).not.toBeVisible()
    })

    test('SENIOR sees projects page (read-only)', async ({ asSenior: page }) => {
      await page.goto('/projects')
      await expect(page.getByText('AI Platform v2')).toBeVisible()
      // No create button
      await expect(page.getByRole('button', { name: /новий проєкт/i })).not.toBeVisible()
    })

    test('HR sees create button', async ({ asHr: page }) => {
      await page.goto('/projects')
      await expect(page.getByRole('button', { name: /новий проєкт/i })).toBeVisible()
    })

    test('ADMIN sees create and archive buttons', async ({ asAdmin: page }) => {
      await page.goto('/projects')
      await expect(page.getByRole('button', { name: /новий проєкт/i })).toBeVisible()
      // ut-27 (PR 34 round 1) removed the inline trash/archive icon button from cards.
      // The archive action lives on the project detail header now. The list page only
      // exposes the «Архив» tab — guarded behind ADMIN role.
      await expect(page.getByTestId('toggle-archived-projects')).toBeVisible()
    })
  })

  // ---------------------------------------------------------------------------
  // Filter tabs
  // ---------------------------------------------------------------------------

  test.describe('Filters', () => {
    // SPEC-M-5 (PR #646 fix-round 1): tabs are now «Активные | Ожидают
    // подтверждения | Отклонённые | Архив» (task-project-status-filter-ui,
    // design spec §2, «Почему уходит вкладка «Все»») — the old «Все» tab
    // this comment used to describe (Round 5) is gone by design, not by
    // accident: every project now has an unambiguous single status/archival
    // bucket, so a fourth "everything, non-archived" view would just be a
    // duplicate of «Активные» plus the two new statuses. The "Все" tab TEST
    // that used to live here is removed for the same reason — there is no
    // longer a tab named «Все» for `getByRole('tab', { name: 'Все' })` to
    // find, and nothing else in this suite exercised. Archived projects are
    // still hidden by default and still only surface under «Архив»
    // (ADMIN-only) — that part of the old comment stays true.
    test('"Активные" tab shows only non-archived projects', async ({ asAdmin: page }) => {
      await page.goto('/projects')
      await page.getByRole('button', { name: 'Активні' }).click()
      await expect(page.getByText('AI Platform v2')).toBeVisible()
      // Archived fixture project is excluded by the API (?archived=false).
      await expect(page.getByText('EdTech Portal')).not.toBeVisible()
    })

    test('"Архив" tab shows only archived projects', async ({ asAdmin: page }) => {
      await page.goto('/projects')
      await page.getByTestId('toggle-archived-projects').click()
      // Card itself is the most reliable target — the inner <p> may briefly be
      // hidden during the AnimatePresence exit/enter animation, but the card
      // (with data-archived='true') becomes visible as soon as the query
      // resolves.
      await expect(page.getByTestId(`project-row-${PROJECTS[1]!.id}`)).toBeVisible()
      await expect(page.getByText('AI Platform v2')).not.toBeVisible()
    })
  })

  // ---------------------------------------------------------------------------
  // Create project dialog
  // ---------------------------------------------------------------------------

  test.describe('Create project', () => {
    test('opens dialog with correct title', async ({ asAdmin: page }) => {
      await page.goto('/projects')
      await page.getByRole('button', { name: /новий проєкт/i }).click()
      await expect(page.getByRole('dialog')).toBeVisible()
      await expect(page.getByRole('heading', { name: 'Новий проєкт' })).toBeVisible()
    })

    test('submits POST with all required fields filled', async ({ asAdmin: page }) => {
      const postReq = page.waitForRequest(
        (req) => req.url().includes('/projects') && req.method() === 'POST',
      )

      await page.goto('/projects')
      await page.getByRole('button', { name: /новий проєкт/i }).click()
      await expect(page.getByRole('dialog')).toBeVisible()

      const dialog = page.getByRole('dialog')

      const nameInput = dialog.getByPlaceholder('AI Platform v2')
      await nameInput.fill('My New Project')
      await nameInput.blur()

      const companyInput = dialog.getByPlaceholder('TechCorp AI')
      await companyInput.fill('ClientCorp')
      await companyInput.blur()

      // Domain is a native <select> — scope to dialog to avoid page-level selects
      await dialog.locator('select').first().selectOption('EdTech')

      // Senior — second <select> in dialog
      await dialog.locator('select').nth(1).selectOption({ label: 'Senior Dev' })

      const rateInput = dialog.getByPlaceholder('5000')
      await rateInput.fill('4000')
      await rateInput.blur()

      await page.getByRole('button', { name: 'Створити' }).click()

      const req = await postReq
      const body = JSON.parse(req.postData() ?? '{}') as Record<string, unknown>
      expect(body).toMatchObject({ name: 'My New Project', companyName: 'ClientCorp' })
    })

    test('validation: empty required fields show errors on blur', async ({ asAdmin: page }) => {
      await page.goto('/projects')
      await page.getByRole('button', { name: /новий проєкт/i }).click()

      const nameInput = page.getByPlaceholder('AI Platform v2')
      await nameInput.clear()
      await nameInput.blur()
      // Zod v4 message for min(1) — match either custom or default
      await expect(page.locator('.text-destructive').first()).toBeVisible()
    })

    test('cancel closes dialog without POST', async ({ asAdmin: page }) => {
      let postCalled = false
      page.on('request', (req) => {
        if (req.url().includes('/projects') && req.method() === 'POST') postCalled = true
      })

      await page.goto('/projects')
      await page.getByRole('button', { name: /новий проєкт/i }).click()
      await page.getByRole('button', { name: 'Скасувати' }).click()
      await expect(page.getByRole('dialog')).not.toBeVisible()
      expect(postCalled).toBe(false)
    })
  })

  // ---------------------------------------------------------------------------
  // Project archive / unarchive — see tests/projects/projects-archive.spec.ts
  //
  // Round 5 (drop status enum) removed the close/reopen flow: project
  // lifecycle is now binary (ACTIVE ↔ ARCHIVED) with archive/unarchive
  // exclusively driving the transition. The dedicated archive spec covers
  // all related UI assertions.
  // ---------------------------------------------------------------------------

  // ---------------------------------------------------------------------------
  // Project members — on detail page
  // ---------------------------------------------------------------------------

  test.describe('Project members', () => {
    test('detail page shows team section with senior', async ({ asAdmin: page }) => {
      await page.goto(`/projects/${PROJECTS[0]!.id}`)
      // Team section with senior name
      await expect(page.getByText('Senior Dev')).toBeVisible()
    })

    test('ADMIN sees "Додати до складу" button on active project detail', async ({
      asAdmin: page,
    }) => {
      await page.goto(`/projects/${PROJECTS[0]!.id}`)
      // PR #178 added a second «Добавить» button in the credentials section
      // (data-testid="credentials-add-btn" sits ON the button — .filter({hasNot})
      // checks descendants only, so intersect with :not() instead).
      const membersAddBtn = page
        .getByRole('button', { name: /додати до складу/i })
        .and(page.locator(':not([data-testid="credentials-add-btn"])'))
      await expect(membersAddBtn).toBeVisible()
    })

    test('"Додати до складу" opens edit dialog', async ({ asAdmin: page }) => {
      await page.goto(`/projects/${PROJECTS[0]!.id}`)
      const membersAddBtn = page
        .getByRole('button', { name: /додати до складу/i })
        .and(page.locator(':not([data-testid="credentials-add-btn"])'))
      await membersAddBtn.click()
      await expect(page.getByRole('dialog')).toBeVisible()
    })

    test('cancel closes dialog', async ({ asAdmin: page }) => {
      await page.goto(`/projects/${PROJECTS[0]!.id}`)
      const membersAddBtn = page
        .getByRole('button', { name: /додати до складу/i })
        .and(page.locator(':not([data-testid="credentials-add-btn"])'))
      await membersAddBtn.click()
      // Dialog has Отмена or close via Escape
      const cancelBtn = page.getByRole('button', { name: 'Скасувати' })
      if (await cancelBtn.isVisible()) {
        await cancelBtn.click()
      } else {
        await page.keyboard.press('Escape')
      }
      await expect(page.getByRole('dialog')).not.toBeVisible()
    })
  })

  // ---------------------------------------------------------------------------
  // New project metadata fields (PR #8: BA audit findings)
  // ---------------------------------------------------------------------------

  test.describe('Project metadata fields', () => {
    test('create dialog shows new metadata fields', async ({ asAdmin: page }) => {
      await page.goto('/projects')
      await page.getByRole('button', { name: /новий проєкт/i }).click()
      await expect(page.getByRole('dialog')).toBeVisible()

      const dialog = page.getByRole('dialog')

      // Check for metadata field labels in create dialog
      await expect(dialog.getByText('Стек технологій')).toBeVisible()
      await expect(dialog.getByText('Склад команди')).toBeVisible()
      await expect(dialog.getByText('Бенефіти')).toBeVisible()
    })

    test('create project with all metadata fields filled', async ({ asAdmin: page }) => {
      const postReq = page.waitForRequest(
        (req) => req.url().includes('/projects') && req.method() === 'POST',
      )

      await page.goto('/projects')
      await page.getByRole('button', { name: /новий проєкт/i }).click()
      await expect(page.getByRole('dialog')).toBeVisible()

      const dialog = page.getByRole('dialog')

      // Fill required fields first
      await dialog.getByPlaceholder('AI Platform v2').fill('Test Project')
      await dialog.getByPlaceholder('TechCorp AI').fill('Test Company')
      await dialog.locator('select').first().selectOption('EdTech')
      await dialog.locator('select').nth(1).selectOption({ label: 'Senior Dev' })
      await dialog.getByPlaceholder('5000').fill('3000')

      // Optional metadata fields, addressed by their visible labels.
      await dialog.getByLabel(assertInCatalog(uk, 'Стек технологій')).fill('React, TypeScript')
      await dialog.getByLabel(assertInCatalog(uk, 'Склад команди')).fill('5-7 developers')
      await dialog.getByLabel(assertInCatalog(uk, 'Бенефіти')).fill('Medical insurance')
      await dialog.getByLabel(assertInCatalog(uk, 'Перегляд зарплати')).fill('Every 6 months')
      await dialog.getByLabel(assertInCatalog(uk, 'Корпоративна техніка')).fill('MacBook Pro')
      await dialog.getByLabel(assertInCatalog(uk, 'Загальні нотатки')).fill('Starts in January')

      // task-drop-share-e2e (Flow 0): paymentType moved from a free-text
      // Input to a 3-value enum Select (ADR 2026-07-13-payment-type-income-
      // routing D1) — pick an option via the Select instead of `.fill()`.
      await dialog.getByTestId('project-payment-type-trigger').click()
      await page.getByRole('option', { name: 'USDT', exact: true }).click()

      await page.getByRole('button', { name: 'Створити' }).click()

      const req = await postReq
      const body = JSON.parse(req.postData() ?? '{}') as Record<string, unknown>
      expect(body).toMatchObject({
        name: 'Test Project',
        companyName: 'Test Company',
        techStack: 'React, TypeScript',
        teamSize: '5-7 developers',
        benefits: 'Medical insurance',
        paymentType: 'USDT',
        salaryReview: 'Every 6 months',
        corpTech: 'MacBook Pro',
        notesGeneral: 'Starts in January',
      })
    })

    test('edit project dialog shows and updates metadata fields', async ({ asAdmin: page }) => {
      // Mock project with metadata fields
      const projectWithMetadata = {
        ...PROJECTS[0],
        techStack: 'Vue.js, Python',
        teamSize: '3-4 developers',
        benefits: 'Remote work',
        paymentType: 'Hourly',
        salaryReview: 'Quarterly',
        corpTech: 'Agile/Scrum',
        notesGeneral: 'Great project with modern stack',
      }

      await page.route(`${API_GLOB}/projects/${PROJECTS[0]!.id}`, (r) => {
        if (r.request().method() === 'GET') {
          return r.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify(projectWithMetadata),
          })
        }
        return r.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            ...projectWithMetadata,
            ...(JSON.parse(r.request().postData() ?? '{}') as object),
          }),
        })
      })

      await page.goto(`/projects/${PROJECTS[0]!.id}`)

      await page
        .getByRole('button', { name: /редагув/i })
        .or(page.getByTitle(/редагув/i))
        .click()
      const dialog = page.getByRole('dialog')

      const techStack = dialog.getByLabel(assertInCatalog(uk, 'Стек технологій'))
      const notes = dialog.getByLabel(assertInCatalog(uk, 'Загальні нотатки'))
      await expect(techStack).toHaveValue('Vue.js, Python')
      await expect(dialog.getByLabel(assertInCatalog(uk, 'Склад команди'))).toHaveValue(
        '3-4 developers',
      )
      await expect(notes).toHaveValue('Great project with modern stack')

      await techStack.fill('React, Go')
      await notes.fill('Moved to React')
      const patchReq = page.waitForRequest(
        (req) => req.url().includes('/projects/') && req.method() === 'PATCH',
      )
      await dialog.getByRole('button', { name: assertInCatalog(uk, 'Зберегти') }).click()
      // Only what was typed: a field left alone must not overwrite a newer value (QA-M-1).
      expect(JSON.parse((await patchReq).postData() ?? '{}')).toEqual({
        techStack: 'React, Go',
        notesGeneral: 'Moved to React',
      })
    })

    test('long links and unbroken text wrap inside the details card', async ({ asAdmin: page }) => {
      const link = `https://example.com/${'a'.repeat(160)}`
      await page.route(`${API_GLOB}/projects/${PROJECTS[0]!.id}`, (r) =>
        r.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            ...PROJECTS[0],
            techStack: 'b'.repeat(200),
            teamSize: 'c'.repeat(100),
            benefits: link,
            salaryReview: 'd'.repeat(200),
            corpTech: 'e'.repeat(200),
            notesGeneral: `Docs: ${link}`,
          }),
        }),
      )
      for (const width of [320, 768, 1280]) {
        await page.setViewportSize({ width, height: 900 })
        await page.goto(`/projects/${PROJECTS[0]!.id}`)
        for (const start of ['bbb', 'ccc', link, 'ddd', 'eee', 'Docs: ']) {
          const value = page.getByText(new RegExp(`^${start.slice(0, 24)}`))
          await expect(value).toBeVisible()
          const { right, cardRight } = await value.evaluate((el) => {
            // The text itself, not its box: text that does not wrap leaves the box.
            const range = document.createRange()
            range.selectNodeContents(el)
            const card = el.closest('[data-slot="card"], .rounded-lg, .rounded-xl')
            if (!card) throw new Error('the value is in no card')
            return {
              right: range.getBoundingClientRect().right,
              cardRight: card.getBoundingClientRect().right,
            }
          })
          expect(right, `${start.slice(0, 24)} leaves the card at ${width}px`).toBeLessThanOrEqual(
            cardRight,
          )
        }
      }
    })

    test('metadata fields respect character limits (varchar constraints)', async ({
      asAdmin: page,
    }) => {
      await page.goto('/projects')
      await page.getByRole('button', { name: /новий проєкт/i }).click()
      await expect(page.getByRole('dialog')).toBeVisible()

      const dialog = page.getByRole('dialog')

      // Limits of the shared schema. Keystrokes go through `maxLength`; `fill()`
      // sets the value directly and would skip it.
      const techStack = dialog.getByLabel(assertInCatalog(uk, 'Стек технологій'))
      await techStack.fill('A'.repeat(499))
      await techStack.pressSequentially('BCD')
      await expect(techStack).toHaveValue(`${'A'.repeat(499)}B`)

      const notes = dialog.getByLabel(assertInCatalog(uk, 'Загальні нотатки'))
      await notes.fill('A'.repeat(999))
      await notes.pressSequentially('BCD')
      await expect(notes).toHaveValue(`${'A'.repeat(999)}B`)
    })

    test('metadata fields are displayed in project detail view', async ({ asAdmin: page }) => {
      // Mock project with filled metadata. paymentType is now a 3-value enum
      // (task-drop-share-e2e Flow 0, ADR 2026-07-13-payment-type-income-
      // routing D1) — use a real enum member ('GIG_CONTRACT') instead of the
      // stale free-text value; the page renders its RU label
      // (PAYMENT_TYPE_LABELS), not the raw enum string.
      const projectWithMetadata = {
        ...PROJECTS[0],
        techStack: 'React, Node.js, PostgreSQL',
        teamSize: '5-8 developers',
        benefits: 'Health insurance, vacation days',
        paymentType: 'GIG_CONTRACT',
        salaryReview: 'Annual',
        corpTech: 'Microservices, Docker',
        notesGeneral: 'Long-term strategic project',
      }

      await page.route(`${API_GLOB}/projects/${PROJECTS[0]!.id}`, (r) => {
        if (r.request().method() === 'GET') {
          return r.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify(projectWithMetadata),
          })
        }
        return r.continue()
      })

      await page.goto(`/projects/${PROJECTS[0]!.id}`)

      // Check if metadata is displayed somewhere on the page
      await expect(page.getByText('React, Node.js, PostgreSQL')).toBeVisible()
      await expect(page.getByText('5-8 developers')).toBeVisible()
      await expect(page.getByText('Health insurance, vacation days')).toBeVisible()
      // enum 'GIG_CONTRACT' renders as its RU label, not the raw value.
      await expect(page.getByText('гіг-контракт')).toBeVisible()
      await expect(page.getByText('Annual')).toBeVisible()
      await expect(page.getByText('Microservices, Docker')).toBeVisible()
      await expect(page.getByText('Long-term strategic project')).toBeVisible()
    })
  })

  // ---------------------------------------------------------------------------
  // Edge cases
  // ---------------------------------------------------------------------------

  test.describe('Edge cases', () => {
    test('empty projects list renders without crash', async ({ page }) => {
      await mockAuthAs(page, USERS.admin)
      await page.route(`${API_GLOB}/projects`, (r) =>
        r.fulfill({ status: 200, contentType: 'application/json', body: '[]' }),
      )
      await page.goto('/projects')
      await expect(page.getByTestId('projects-search-input')).toBeVisible()
    })

    test('archive tab shows empty state when no archived projects', async ({ page }) => {
      await mockAuthAs(page, USERS.admin)
      // Override the parametrised mock to always return an empty list,
      // simulating the "Архив пуст" empty state.
      await page.route(/\/api\/projects(\?.*)?$/, (r) =>
        r.fulfill({ status: 200, contentType: 'application/json', body: '[]' }),
      )
      await page.goto('/projects')
      await page.getByTestId('toggle-archived-projects').click()
      await expect(page.getByText('AI Platform v2')).not.toBeVisible()
      await expect(page.getByText('Архів порожній')).toBeVisible()
    })

    test('JUNIOR on /projects → redirected to /project (route-guard PR #184)', async ({
      asJunior: page,
    }) => {
      // PR #184 introduced a declarative route-guard in CrmLayout: JUNIOR is
      // not in the allowed roles for /projects, so the guard fires a
      // beforeLoad redirect to the JUNIOR role-home (/project) before
      // the projects page ever renders. The old behaviour (JUNIOR saw the
      // list with management controls hidden) is replaced by a hard redirect.
      await page.route(/\/api\/projects(\?.*)?$/, (r) => {
        if (r.request().method() !== 'GET') return r.fallback()
        return r.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify([]),
        })
      })
      await page.goto('/projects')
      await expect(page).toHaveURL('/project', { timeout: 8000 })
      await expect(page).not.toHaveURL('/projects')
    })
  })
})

// The v2 list (docs/design/screens/projects/projects.md §3): requests, widths and every state.
const listRow = (n: number, over: Record<string, unknown> = {}) => ({
  ...PROJECTS[0]!,
  id: `d1000000-0000-4000-8000-00000000010${n}`,
  ...over,
})
const DROP_ID = 'd1000000-0000-4000-8000-0000000000d1'
const LIST = [
  listRow(1, {
    companyName: 'Northwind Labs',
    name: 'Платформа аналітики',
    rate: 3200,
    currency: 'USD',
  }),
  listRow(2, {
    companyName: 'Blue Harbor International Shipping and Logistics',
    name: 'Особистий кабінет перевізника',
    rate: 128000,
    currency: 'UAH',
    dropId: DROP_ID,
    dropName: 'Marta Drop',
  }),
]
const PENDING = [
  listRow(3, { companyName: 'Fernwood', name: 'Каталог', status: 'DRAFT', dropId: DROP_ID }),
]
const REFUSED = [
  listRow(4, {
    companyName: 'Cedar Point',
    name: 'Мобільний застосунок',
    status: 'REJECTED',
    rejectionReason: 'Клієнт просить почати не раніше березня, а команда зайнята до кінця літа',
  }),
]

test.describe('Projects list v2', () => {
  const content = (page: Page) => page.getByTestId('app-content')
  const serve = (page: Page, reply: (route: Route) => unknown) =>
    page.route(new RegExp(`${API_RE}/projects(\\?.*)?$`), (r) =>
      r.request().method() === 'GET' ? reply(r) : r.fallback(),
    )

  for (const width of [375, 1440]) {
    test(`${width}px: the load repeats no request, and one press creates one project`, async ({
      asAdmin: page,
    }) => {
      await page.setViewportSize({ width, height: 900 })
      const log = recordNetwork(page)
      await page.goto('/projects')
      await expect(page.getByTestId('projects-list')).toBeVisible()
      await page.waitForLoadState('networkidle')
      expectNoDuplicates(await log.stop())

      const posts: string[] = []
      page.on('request', (r) => {
        if (r.method() === 'POST' && /\/api\/projects$/.test(r.url())) posts.push(r.url())
      })
      await page.getByTestId('projects-create').click()
      const dialog = page.getByRole('dialog')
      await dialog.getByPlaceholder('AI Platform v2').fill('Каталог')
      await dialog.getByPlaceholder('TechCorp AI').fill('Northwind Labs')
      await dialog.locator('select').first().selectOption('EdTech')
      await dialog.locator('select').nth(1).selectOption({ label: 'Senior Dev' })
      await dialog.getByPlaceholder('5000').fill('4000')
      await dialog.getByRole('button', { name: 'Створити' }).dblclick()
      await expect(dialog).toHaveCount(0)
      expect(posts).toHaveLength(1)
    })

    test(`${width}px: the rows arrive where the skeleton stood`, async ({ asAdmin: page }) => {
      let release = () => {}
      const gate = new Promise<void>((resolve) => {
        release = resolve
      })
      await serve(page, async (r) => {
        await gate
        await r.fulfill({ json: LIST })
      })
      await page.setViewportSize({ width, height: 900 })
      await page.goto('/projects')
      const place = async (testId: string) => {
        await expect(page.getByTestId(testId)).toBeVisible()
        const box = (await page.getByTestId(testId).boundingBox())!
        return { x: box.x, y: box.y, width: box.width }
      }
      const before = await place('projects-skeleton')
      release()
      expect(await place('projects-list')).toEqual(before)
    })
  }

  test('crossing the breakpoints asks nothing and keeps the search', async ({ asAdmin: page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/projects')
    await page.getByTestId('projects-search-input').fill('tech')
    await expect(page.getByTestId('projects-list')).toBeVisible()
    await page.waitForLoadState('networkidle')
    const log = recordNetwork(page)
    for (const width of [768, 375, 1440]) {
      await page.setViewportSize({ width, height: 900 })
      await expect(page.getByTestId('projects-search-input')).toHaveValue('tech')
    }
    await page.waitForTimeout(500) // let any refetch a remount would trigger go out
    expect((await log.stop()).requests).toBe(0)
  })

  const STATES: [name: string, query: string, testId: string, reply: (r: Route) => unknown][] = [
    ['list-active', '', 'projects-list', (r) => r.fulfill({ json: LIST })],
    ['list-loading', '', 'projects-skeleton', () => new Promise(() => {})],
    ['list-empty', '', 'projects-empty', (r) => r.fulfill({ json: [] })],
    ['list-error', '', 'projects-fetch-error', (r) => r.fulfill({ status: 500, json: {} })],
    ['list-pending', '?status=PENDING', 'projects-list', (r) => r.fulfill({ json: PENDING })],
    ['list-rejected', '?status=REJECTED', 'projects-list', (r) => r.fulfill({ json: REFUSED })],
    ['list-archive-empty', '?status=ARCHIVED', 'projects-empty', (r) => r.fulfill({ json: [] })],
  ]
  for (const [name, query, testId, reply] of STATES) {
    test(`${name}: fits every width`, async ({ asAdmin: page }) => {
      await serve(page, reply)
      await page.goto(`/projects${query}`)
      await expect(page.getByTestId(testId)).toBeVisible({ timeout: 20_000 })
      await onEveryWidth(page, name, content(page))
    })
  }

  test('list-no-match and list-offline: fit every width', async ({ asAdmin: page, context }) => {
    await serve(page, (r) => r.fulfill({ json: LIST }))
    await page.goto('/projects')
    await page.getByTestId('projects-search-input').fill('zzz')
    await expect(page.getByTestId('projects-no-match')).toBeVisible()
    await onEveryWidth(page, 'list-no-match', content(page))
    await page.getByRole('button', { name: 'Скинути фільтри' }).click()
    await context.setOffline(true)
    await expect(page.getByTestId('projects-offline')).toBeVisible()
    await onEveryWidth(page, 'list-offline', content(page))
  })

  test('list-senior: the share and both answers fit every width', async ({ asSenior: page }) => {
    await serve(page, (r) => r.fulfill({ json: PENDING }))
    await page.goto('/projects?status=PENDING')
    await expect(page.getByTestId('projects-list')).toBeVisible()
    await onEveryWidth(page, 'list-senior', content(page))
  })
})
