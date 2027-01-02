import type { Locator, Page, Route } from '@playwright/test'
import { test, expect, PROJECTS, USERS, mockAuthAs, API_GLOB, API_RE } from './fixtures'
import { onEveryWidth } from './fixtures/screen-check'
import { MOCK_TRANSACTION } from './fixtures/mock-routes-finance'
import { jsonValid } from './fixtures/route-helpers'
import { loadMessages, assertInCatalog } from '../fixtures/catalog'
import { expectNoDuplicates, recordNetwork } from '../fixtures/network-log'
import { settled } from '../fixtures/settled'
import { pendingResponseSchema } from '../../../packages/shared/src/schemas/pending'
import { apiErrorEnvelopeSchema } from '../../../packages/shared/src/schemas/api-errors'
import { userProfileSchema } from '../../../packages/shared/src/schemas/users'
import { transactionSchema } from '../../../packages/shared/src/schemas/finance/transaction'
import {
  archiveImpactSchema,
  projectDetailSchema,
  projectSchema,
  cascadeRequiredErrorSchema,
} from '../../../packages/shared/src/schemas/projects'
import { projectCredentialSchema } from '../../../packages/shared/src/schemas/credentials'
import {
  holdWhile,
  pointAtRest,
  pressEarly,
  pressOnceRead,
  pressTwice,
  tapAgainAfterClose,
} from './fixtures/press'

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

      await dialog.getByLabel(assertInCatalog(uk, 'Домен')).selectOption('EdTech')
      await dialog
        .getByLabel(assertInCatalog(uk, 'Сеньйор'), { exact: true })
        .selectOption({ label: 'Senior Dev' })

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
      await page.getByTestId('tab-members').click()
      await expect(page.getByTestId('effective-team-senior')).toContainText('Senior Dev')
    })

    test('ADMIN sees "Додати до складу" button on active project detail', async ({
      asAdmin: page,
    }) => {
      await page.goto(`/projects/${PROJECTS[0]!.id}`)
      await page.getByTestId('tab-members').click()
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
      await page.getByTestId('tab-members').click()
      const membersAddBtn = page
        .getByRole('button', { name: /додати до складу/i })
        .and(page.locator(':not([data-testid="credentials-add-btn"])'))
      await membersAddBtn.click()
      await expect(page.getByRole('dialog')).toBeVisible()
    })

    test('cancel closes dialog', async ({ asAdmin: page }) => {
      await page.goto(`/projects/${PROJECTS[0]!.id}`)
      await page.getByTestId('tab-members').click()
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
      await dialog.getByLabel(assertInCatalog(uk, 'Домен')).selectOption('EdTech')
      await dialog
        .getByLabel(assertInCatalog(uk, 'Сеньйор'), { exact: true })
        .selectOption({ label: 'Senior Dev' })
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

/** The words of a plain text that do not stand on one line: a broken one has pieces at two heights. */
const brokenWords = (line: Locator) =>
  line.evaluate((el) => {
    const text = el.firstChild!
    return [...text.textContent!.matchAll(/\S+/g)]
      .filter(({ 0: word, index }) => {
        const range = document.createRange()
        range.setStart(text, index)
        range.setEnd(text, index + word.length)
        return new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size > 1
      })
      .map(([word]) => word)
  })

// The v2 list (docs/design/screens/projects/projects.md §3): requests, widths and every state.
const listRow = (n: number, over: Record<string, unknown> = {}) => ({
  ...PROJECTS[0]!,
  id: `d1000000-0000-4000-8000-00000000010${n.toString(16)}`,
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

/** The row with the most in it: both names in the caption and both answers. */
const FULLEST = listRow(5, {
  companyName: 'Cross-border International Settlement Company 1766840000000',
  name: 'Платформа розрахунків для регіональних партнерів',
  seniorName: 'Олександра-Вікторія Костянтинівна Заболотна-Мартиненко',
  status: 'DRAFT',
  dropId: DROP_ID,
  dropName: 'Marta Drop-Kowalska 1766840000000',
})

function intersects(
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number },
): boolean {
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y
}

/** Answers in the shape the real API gives; `jsonValid` fails the test when a mock drifts from it. */
const giveList = (r: Route, rows: unknown[]) => jsonValid(r, projectSchema.array(), rows)
const giveDetail = (r: Route, over: Record<string, unknown> = {}) =>
  jsonValid(r, projectDetailSchema, { ...DETAIL, ...over })
/** Holds an answer back until `resolve()`. */
const gate = () => {
  let resolve = () => {}
  const promise = new Promise<void>((done) => (resolve = done))
  return { promise, resolve }
}
const refuse = (r: Route, status: 404 | 500) => {
  const code = status === 404 ? 'PROJECT_NOT_FOUND' : 'GENERIC'
  return jsonValid(r, apiErrorEnvelopeSchema, { statusCode: status, code, message: code }, status)
}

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
      await dialog.getByLabel(assertInCatalog(uk, 'Домен')).selectOption('EdTech')
      await dialog
        .getByLabel(assertInCatalog(uk, 'Сеньйор'), { exact: true })
        .selectOption({ label: 'Senior Dev' })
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
        await giveList(r, LIST)
      })
      await page.setViewportSize({ width, height: 900 })
      await page.goto('/projects')
      const place = async (testId: string) => {
        await expect(page.getByTestId(testId)).toBeVisible()
        const box = (await page.getByTestId(testId).boundingBox())!
        return { x: box.x, y: box.y, width: box.width }
      }
      await expect(page.getByTestId('projects-skeleton')).toBeVisible()
      await page.evaluate(() => document.fonts.ready.then(() => undefined))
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
    ['list-active', '', 'projects-list', (r) => giveList(r, LIST)],
    ['list-loading', '', 'projects-skeleton', () => new Promise(() => {})],
    ['list-empty', '', 'projects-empty', (r) => giveList(r, [])],
    ['list-error', '', 'projects-fetch-error', (r) => refuse(r, 500)],
    ['list-pending', '?status=PENDING', 'projects-list', (r) => giveList(r, PENDING)],
    ['list-rejected', '?status=REJECTED', 'projects-list', (r) => giveList(r, REFUSED)],
    ['list-archive-empty', '?status=ARCHIVED', 'projects-empty', (r) => giveList(r, [])],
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
    await serve(page, (r) => giveList(r, LIST))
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
    await serve(page, (r) => giveList(r, PENDING))
    await page.goto('/projects?status=PENDING')
    await expect(page.getByTestId('projects-list')).toBeVisible()
    await onEveryWidth(page, 'list-senior', content(page))
  })

  for (const width of [320, 359, 360, 375]) {
    test(`${width}px: the name of a project wraps between its words, beside a long sum`, async ({
      asAdmin: page,
    }) => {
      const name = 'Портал самообслуговування клієнтів'
      const sum = { name, rate: 128000, currency: 'UAH' }
      const [active, waiting] = [listRow(1, sum), { ...PENDING[0]!, ...sum }]
      await serve(page, (r) => giveList(r, [active, waiting]))
      await page.setViewportSize({ width, height: 800 })
      for (const [query, { id }] of [
        ['', active],
        ['?status=PENDING', waiting],
      ] as const) {
        await page.goto(`/projects${query}`)
        const row = page.getByTestId(`project-row-${id}`)
        const text = row.getByText(name, { exact: true })
        await expect(text).toBeVisible()
        await settled(page)
        expect(await brokenWords(text)).toEqual([])
        const rate = row.getByTestId(`project-row-${id}-rate`)
        const status = row.getByTestId(`project-row-${id}-status-pending`)
        await standApart(row, query ? { text, rate, status } : { text, rate }, width)
      }
    })
  }

  for (const width of [320, 359, 360]) {
    test(`${width}px: a long company keeps its words whole, and the sum goes under it`, async ({
      asAdmin: page,
    }) => {
      const sum = { rate: 123456, currency: 'USDT' }
      const long = listRow(1, { ...sum, companyName: 'Довгоназванська Агропромислова' })
      const short = listRow(2, { ...sum, companyName: 'Acme' })
      await serve(page, (r) => giveList(r, [long, short]))
      await page.setViewportSize({ width, height: 800 })
      await page.goto('/projects')
      const parts = (id: string, company: string) => {
        const row = page.getByTestId(`project-row-${id}`)
        return {
          row,
          text: row.getByRole('link', { name: company }),
          rate: row.getByTestId(`project-row-${id}-rate`),
        }
      }
      const { row, ...pieces } = parts(long.id, long.companyName)
      await expect(pieces.text).toBeVisible()
      await settled(page)
      expect(await brokenWords(pieces.text)).toEqual([])
      await standApart(row, pieces, width)
      // A company that fits keeps the sum on its line.
      const beside = parts(short.id, short.companyName)
      const tops = await Promise.all([beside.text.boundingBox(), beside.rate.boundingBox()])
      expect(Math.abs(tops[0]!.y - tops[1]!.y)).toBeLessThanOrEqual(1)
    })
  }

  /**
   * `scrollWidth` cannot see two cells painted over each other, so the boxes of the pieces of a row
   * are compared: none is cut, leaves the row or covers another.
   */
  const standApart = async (row: Locator, pieces: Record<string, Locator>, width: number) => {
    const rowBox = (await row.boundingBox())!
    const boxes: [string, NonNullable<Awaited<ReturnType<typeof row.boundingBox>>>][] = []
    for (const [name, piece] of Object.entries(pieces)) {
      await expect(piece, `${name} at ${width}px`).toBeVisible()
      // The painted text, not the grid cell around it.
      const box = await piece.evaluate((node) => {
        const range = document.createRange()
        range.selectNodeContents(node)
        const r = (node.tagName === 'BUTTON' ? node : range).getBoundingClientRect()
        return { x: r.x, y: r.y, width: r.width, height: r.height }
      })
      expect(box.x, `${name} starts in the row at ${width}px`).toBeGreaterThanOrEqual(rowBox.x)
      expect(box.x + box.width, `${name} ends in the row at ${width}px`).toBeLessThanOrEqual(
        rowBox.x + rowBox.width + 1,
      )
      const cut = await piece.evaluate((node) => node.scrollWidth - node.clientWidth)
      expect(cut, `px of ${name} cut off at ${width}px`).toBeLessThanOrEqual(1)
      for (const [other, otherBox] of boxes) {
        expect(intersects(box, otherBox), `${name} covers ${other} at ${width}px`).toBe(false)
      }
      boxes.push([name, box])
    }
  }
  const fullestPieces = (row: Locator) => ({
    company: row.getByRole('link', { name: /^Cross-border/ }),
    project: row.getByText(FULLEST.name, { exact: true }),
    senior: row.getByText(FULLEST.seniorName!, { exact: true }),
    rate: row.getByTestId(`project-row-${FULLEST.id}-rate`),
    status: row.getByTestId(`project-row-${FULLEST.id}-status-pending`),
    caption: row.getByTestId(`project-row-${FULLEST.id}-status-caption`),
    approve: row.getByTestId(`project-approval-approve-${FULLEST.id}`),
    reject: row.getByTestId(`project-approval-reject-${FULLEST.id}`),
  })

  test('list-senior: no piece of the fullest row covers another, is cut, or leaves the row', async ({
    asSenior: page,
  }) => {
    await serve(page, (r) => giveList(r, [FULLEST]))
    await page.goto('/projects?status=PENDING')
    const row = page.getByTestId(`project-row-${FULLEST.id}`)
    const pieces = fullestPieces(row)
    await expect(pieces.caption).toContainText(FULLEST.dropName!)
    await expect(pieces.caption).toContainText(FULLEST.seniorName!)
    for (const width of [320, 375, 768, 1024, 1056, 1100, 1176, 1249, 1280, 1440]) {
      await page.setViewportSize({ width, height: 900 })
      await settled(page)
      await standApart(row, pieces, width)
      const target = width < 1024 ? 44 : 24
      for (const button of [pieces.approve, pieces.reject]) {
        expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(target)
      }
    }
  })

  test('list-senior: below the desktop the whole names are read, and the junior counter is one line', async ({
    asSenior: page,
  }) => {
    await serve(page, (r) => giveList(r, [FULLEST]))
    await page.goto('/projects?status=PENDING')
    const row = page.getByTestId(`project-row-${FULLEST.id}`)
    const { company, project, senior } = fullestPieces(row)
    const juniors = row.getByTestId(`project-row-${FULLEST.id}-juniors`)
    for (const width of [320, 375, 768, 834]) {
      await page.setViewportSize({ width, height: 900 })
      await settled(page)
      await standApart(row, { company, project, senior }, width)
      await expect(juniors).toBeVisible()
      const counter = (await juniors.boundingBox())!
      expect(counter.height, `the junior counter at ${width}px`).toBeLessThanOrEqual(20)
      const name = (await senior.boundingBox())!
      expect(intersects(counter, name), `the counter on the name at ${width}px`).toBe(false)
    }
  })

  test('from 1024px every view of the list is one line high and stands inside its strip', async ({
    asAdmin: page,
  }) => {
    await serve(page, (r) => giveList(r, LIST))
    await page.goto('/projects')
    const strip = page.getByTestId('projects-status-tabs')
    for (const width of [1024, 1100, 1280, 1440]) {
      await page.setViewportSize({ width, height: 900 })
      await expect(strip).toBeVisible()
      await settled(page)
      const views = await strip.evaluate((nav) => {
        const track = nav.getBoundingClientRect()
        return [...nav.querySelectorAll('button')].map((button) => {
          const range = document.createRange()
          range.selectNodeContents(button)
          const box = button.getBoundingClientRect()
          return {
            name: button.textContent,
            lines: new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size,
            height: box.height,
            inside: box.left >= track.left && box.right <= track.right,
          }
        })
      })
      expect(views.length).toBe(4)
      for (const { name, lines, height, inside } of views) {
        expect(lines, `lines of «${name}» at ${width}px`).toBe(1)
        expect(height, `height of «${name}» at ${width}px`).toBeGreaterThanOrEqual(24)
        expect(inside, `«${name}» inside the strip at ${width}px`).toBe(true)
      }
    }
  })

  const openCreate = async (page: Page, width: number) => {
    await serve(page, (r) => giveList(r, LIST))
    await page.setViewportSize({ width, height: 900 })
    await page.goto('/projects')
    await expect(page.getByTestId('projects-list')).toBeVisible()
    await page.getByTestId('projects-create').click()
    await expect(page.getByTestId('project-form')).toBeVisible()
  }

  test('create-form: at 1440 the list works beside it, and no width loses the typed text', async ({
    asAdmin: page,
  }) => {
    await openCreate(page, 1440)
    const dialog = page.getByRole('dialog')
    await dialog.getByPlaceholder('AI Platform v2').fill('Каталог')
    // The list is not covered: its right edge ends before the panel begins.
    const list = (await page.getByTestId('projects-scroller').boundingBox())!
    const panel = (await dialog.boundingBox())!
    expect(list.x + list.width).toBeLessThanOrEqual(panel.x)
    await page.getByPlaceholder(assertInCatalog(uk, 'Компанія або проєкт')).fill('Blue')
    await expect(page.getByText('Northwind Labs')).toHaveCount(0)
    await expect(dialog.getByPlaceholder('AI Platform v2')).toHaveValue('Каталог')
    await onEveryWidth(page, 'create-form', dialog)
    await expect(dialog.getByPlaceholder('AI Platform v2')).toHaveValue('Каталог')

    await dialog.getByTestId('project-form-cancel').click()
    const question = page.getByTestId('project-form-discard')
    await expect(question).toBeVisible()
    await onEveryWidth(page, 'create-discard', question)
    await pressOnceRead(
      question.getByRole('button', { name: assertInCatalog(uk, 'Повернутися до форми') }),
    )
    await expect(dialog.getByPlaceholder('AI Platform v2')).toHaveValue('Каталог')
    await dialog.getByTestId('project-form-cancel').click()
    await pressOnceRead(page.getByTestId('project-form-discard-act'))
    await expect(dialog).toHaveCount(0)
  })

  test('create with a drop archived meanwhile: the field says why, and the next press sends what it shows', async ({
    asAdmin: page,
  }) => {
    const sent: Record<string, unknown>[] = []
    await openCreate(page, 1440)
    // After the refusal the list of people has no drop any more.
    await page.route(new RegExp(`${API_RE}/users(\\?.*)?$`), (r) =>
      sent.length > 0 ? jsonValid(r, userProfileSchema.array(), []) : r.fallback(),
    )
    await page.route(new RegExp(`${API_RE}/projects$`), (r) => {
      if (r.request().method() !== 'POST') return r.fallback()
      sent.push(r.request().postDataJSON() as Record<string, unknown>)
      if (sent.length > 1) return r.fallback()
      const code = 'DROP_ARCHIVED'
      return jsonValid(r, apiErrorEnvelopeSchema, { statusCode: 400, code, message: code }, 400)
    })
    const dialog = page.getByRole('dialog')
    await dialog.getByPlaceholder('AI Platform v2').fill('Каталог')
    await dialog.getByPlaceholder('TechCorp AI').fill('Northwind Labs')
    await dialog
      .getByLabel(assertInCatalog(uk, 'Сеньйор'), { exact: true })
      .selectOption({ label: 'Senior Dev' })
    await dialog.getByPlaceholder('5000').fill('4000')
    const drop = dialog.getByTestId('create-project-drop-select')
    await drop.selectOption({ label: USERS.drop.displayName })
    await dialog.getByTestId('project-form-submit').click()
    await expect(drop).toHaveAccessibleDescription('Дропа вже заархівовано')
    await expect(drop.locator('option')).toHaveText([assertInCatalog(uk, 'Без дропа')])
    await expect(drop).toHaveValue('')
    await onEveryWidth(page, 'create-drop-refused', dialog)
    await dialog.getByTestId('project-form-submit').click()
    await expect(dialog).toHaveCount(0)
    expect(sent).toHaveLength(2)
    expect(sent[0]).toMatchObject({ dropId: USERS.drop.id })
    expect(sent[1]).not.toHaveProperty('dropId')
    expect(sent[1]).toMatchObject({ name: 'Каталог', companyName: 'Northwind Labs' })
  })

  test('create without an answer: no second request until the check settles it', async ({
    asAdmin: page,
  }) => {
    const posts: string[] = []
    let made = false
    await openCreate(page, 1440)
    await page.route(new RegExp(`${API_RE}/projects$`), (r) => {
      if (r.request().method() === 'POST') {
        posts.push(r.request().url())
        return r.abort('connectionreset')
      }
      // The check looks for a project made after the press, not for an older namesake.
      const row = listRow(9, {
        companyName: 'Northwind Labs',
        name: 'Нова версія',
        seniorId: USERS.senior.id,
        createdAt: new Date().toISOString(),
      })
      return giveList(r, made ? [...LIST, row] : LIST)
    })
    const dialog = page.getByRole('dialog')
    await dialog.getByPlaceholder('AI Platform v2').fill('Нова версія')
    await dialog.getByPlaceholder('TechCorp AI').fill('Northwind Labs')
    await dialog
      .getByLabel(assertInCatalog(uk, 'Сеньйор'), { exact: true })
      .selectOption({ label: 'Senior Dev' })
    await dialog.getByPlaceholder('5000').fill('4000')
    await dialog.getByTestId('project-form-submit').click()
    const notice = dialog.getByTestId('project-write-unanswered')
    await expect(notice).toBeVisible()
    await onEveryWidth(page, 'create-unanswered', dialog)
    // A real press waits for the button to be free: the event goes past that wait.
    await dialog.getByTestId('project-form-submit').dispatchEvent('click')
    expect(posts).toHaveLength(1)
    made = true
    await notice.getByRole('button', { name: assertInCatalog(uk, 'Перевірити') }).click()
    await expect(dialog).toHaveCount(0)
    await expect(page.getByText('Нова версія')).toBeVisible()
    expect(posts).toHaveLength(1)
  })
})

// The v2 detail (docs/design/screens/projects/projects.md §4): requests, widths and every state.
const DETAIL_ID = PROJECTS[0]!.id
const DETAIL = {
  ...PROJECTS[0]!,
  companyName: 'Blue Harbor International Shipping and Logistics',
  name: 'Особистий кабінет перевізника',
  techStack: 'React, TypeScript, PostgreSQL',
  notesGeneral: 'Команда працює за київським часом. '.repeat(30),
  dropId: DROP_ID,
  dropName: 'Marta Drop',
  dropSharePercent: 5,
  dropSharePercentDefault: 5,
  effectiveDropSharePercent: 5,
  effectiveTeam: {
    senior: {
      id: USERS.senior.id,
      displayName: USERS.senior.displayName,
      email: USERS.senior.email,
      avatarUrl: null,
      avatarDocumentId: null,
      role: 'SENIOR',
      profileNavigable: true,
    },
    hrs: [],
    juniors: [],
    drop: {
      id: DROP_ID,
      displayName: 'Marta Drop',
      email: 'marta.drop@example.com',
      avatarUrl: null,
      avatarDocumentId: null,
      role: 'DROP',
      dropSharePercent: 5,
    },
  },
}
const WAITING_SHARE = {
  percent: 30,
  effectivePercentAfterApproval: 30,
  approverId: USERS.senior.id,
  approverName: USERS.senior.displayName,
}

test.describe('Project detail v2', () => {
  const serveImpact = (page: Page) =>
    page.route(`${API_GLOB}/projects/${DETAIL_ID}/archive-impact`, (r) =>
      jsonValid(r, archiveImpactSchema, { type: 'project', activeMembersCount: 1 }),
    )
  const serve = (page: Page, reply: (route: Route) => unknown) =>
    page.route(`${API_GLOB}/projects/${DETAIL_ID}`, (r) =>
      r.request().method() === 'GET' ? reply(r) : r.fallback(),
    )
  const open = (page: Page) => page.goto(`/projects/${DETAIL_ID}`)
  const scroller = (page: Page) => page.getByTestId('project-scroller')
  /** The page scrolls inside its own box, so what sticks out of it never widens the document. */
  const nothingCut = (page: Page) => async (width: number) => {
    const wide = await scroller(page).evaluate((el) => el.scrollWidth - el.clientWidth)
    expect(wide, `content wider than the page at ${width}`).toBeLessThanOrEqual(0)
  }

  for (const width of [375, 1440]) {
    test(`${width}px: the load repeats no request, and one press saves once`, async ({
      asAdmin: page,
    }) => {
      const patches: string[] = []
      await serve(page, (r) => giveDetail(r))
      await page.route(`${API_GLOB}/projects/${DETAIL_ID}`, (r) => {
        if (r.request().method() !== 'PATCH') return r.fallback()
        patches.push(r.request().postData() ?? '')
        return giveDetail(r)
      })
      await page.setViewportSize({ width, height: 900 })
      const log = recordNetwork(page)
      await open(page)
      await expect(page.getByTestId('project-details')).toBeVisible()
      await page.waitForLoadState('networkidle')
      expectNoDuplicates(await log.stop())

      if (width < 1024) await page.getByTestId('project-actions').click()
      await page.getByTestId('project-edit-button').click()
      const dialog = page.getByRole('dialog')
      await dialog.getByLabel(assertInCatalog(uk, 'Стек технологій')).fill('Go')
      await dialog.getByRole('button', { name: assertInCatalog(uk, 'Зберегти') }).dblclick()
      await expect(dialog).toHaveCount(0)
      expect(patches.map((body) => JSON.parse(body) as unknown)).toEqual([{ techStack: 'Go' }])
    })

    test(`${width}px: the head and the tabs stay in place from tab to tab`, async ({
      asAdmin: page,
    }) => {
      await serve(page, (r) => giveDetail(r))
      await page.setViewportSize({ width, height: 900 })
      await open(page)
      const places = async () => ({
        head: await page.getByTestId('project-identity').boundingBox(),
        tabs: await page.getByTestId(`project-detail-tabs-${DETAIL_ID}`).boundingBox(),
      })
      await expect(page.getByTestId('project-details')).toBeVisible()
      // The web font may land after the first paint and resize the labels: not what is measured.
      await page.evaluate(() => document.fonts.ready.then(() => undefined))
      const before = await places()
      expect(before.head).not.toBeNull()
      for (const tab of ['tab-members', 'tab-finance', 'tab-overview']) {
        await page.getByTestId(tab).click()
        await expect(page.getByTestId(tab)).toHaveAttribute('aria-current', 'page')
        expect(await places(), tab).toEqual(before)
      }
    })
  }

  test('crossing the breakpoints asks nothing and keeps the tab', async ({ asAdmin: page }) => {
    await serve(page, (r) => giveDetail(r))
    await page.setViewportSize({ width: 1440, height: 900 })
    await open(page)
    await page.getByTestId('tab-finance').click()
    await expect(page.getByTestId('project-transactions')).toBeVisible()
    await page.waitForLoadState('networkidle')
    const log = recordNetwork(page)
    for (const width of [1100, 768, 375, 1440]) {
      await page.setViewportSize({ width, height: 900 })
      await expect(page.getByTestId('tab-finance')).toHaveAttribute('aria-current', 'page')
    }
    await page.waitForTimeout(500) // let any refetch a remount would trigger go out
    expect((await log.stop()).requests).toBe(0)
  })

  test('long notes show three lines until asked for more', async ({ asAdmin: page }) => {
    await serve(page, (r) => giveDetail(r))
    await page.setViewportSize({ width: 375, height: 900 })
    await open(page)
    const notes = page.getByTestId('project-notes-text')
    const lines = () =>
      notes.evaluate((el) =>
        Math.round(el.clientHeight / parseFloat(getComputedStyle(el).lineHeight)),
      )
    await expect.poll(lines).toBe(3)
    await page.getByRole('button', { name: assertInCatalog(uk, 'Читати повністю') }).click()
    await expect.poll(lines).toBeGreaterThan(3)
    await page.getByRole('button', { name: assertInCatalog(uk, 'Згорнути') }).click()
    await expect.poll(lines).toBe(3)
  })

  test('detail tabs: overview, team and finance fit every width', async ({ asAdmin: page }) => {
    await serve(page, (r) => giveDetail(r, { pendingSeniorShare: WAITING_SHARE }))
    await open(page)
    for (const tab of ['overview', 'members', 'finance']) {
      await page.getByTestId(`tab-${tab}`).click()
      await expect(page.getByTestId(`tab-${tab}`)).toHaveAttribute('aria-current', 'page')
      await onEveryWidth(page, `detail-${tab}`, scroller(page), nothingCut(page))
    }
  })

  test('the transactions are a table only where every column fits', async ({ asAdmin: page }) => {
    await serve(page, (r) => giveDetail(r))
    await page.route(new RegExp(`${API_RE}/transactions(\\?.*)?$`), (r) =>
      jsonValid(r, transactionSchema.array(), [{ ...MOCK_TRANSACTION, projectId: DETAIL_ID }]),
    )
    await open(page)
    await page.getByTestId('tab-finance').click()
    const block = page.getByTestId('project-transactions')
    await expect(block).toBeVisible()
    for (const width of [375, 640, 768, 1024, 1280, 1440]) {
      await page.setViewportSize({ width, height: 900 })
      await expect(block.getByRole('table')).toHaveCount(width < 1440 ? 0 : 1)
      const hidden = await block.evaluate((el) =>
        Math.max(
          ...[el, ...el.querySelectorAll('*')].map((n) =>
            getComputedStyle(n).overflowX === 'auto' ? n.scrollWidth - n.clientWidth : 0,
          ),
        ),
      )
      expect(hidden, `columns out of sight at ${width}`).toBeLessThanOrEqual(0)
      if (width >= 1024) continue
      for (const name of await block.getByRole('link').all())
        expect((await name.boundingBox())!.height, `a name at ${width}`).toBeGreaterThanOrEqual(44)
    }
  })

  for (const width of [320, 375, 768]) {
    test(`${width}px: a tap on a name of a payout opens that person`, async ({ asAdmin: page }) => {
      const people = [
        { id: 'a1000000-0000-4000-8000-0000000000a1', name: 'Олександра Коваленко-Гай' },
        { id: 'a1000000-0000-4000-8000-0000000000a2', name: 'Максиміліан Вишневецький' },
      ]
      await serve(page, (r) => giveDetail(r))
      await page.route(new RegExp(`${API_RE}/transactions(\\?.*)?$`), (r) =>
        jsonValid(r, transactionSchema.array(), [
          {
            ...MOCK_TRANSACTION,
            type: 'PAYOUT_ADMIN',
            projectId: DETAIL_ID,
            senderId: people[0]!.id,
            senderName: people[0]!.name,
            receiverId: people[1]!.id,
            receiverName: people[1]!.name,
          },
        ]),
      )
      await page.setViewportSize({ width, height: 800 })
      for (const { id, name } of people) {
        await open(page)
        await page.getByTestId('tab-finance').click()
        const links = page.getByTestId('project-transactions').getByRole('link')
        await expect(links).toHaveCount(2)
        const [upper, lower] = await links.evaluateAll((all) =>
          all.map((link) => link.getBoundingClientRect().toJSON() as DOMRect),
        )
        for (const area of [upper!, lower!]) expect(area.height).toBeGreaterThanOrEqual(44)
        const apart = lower!.top >= upper!.bottom - 0.5 || lower!.left >= upper!.right
        expect(apart, `areas ${JSON.stringify([upper, lower])}`).toBe(true)
        const link = links.filter({ hasText: name })
        await link.evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }))
        const area = (await link.boundingBox())!
        await page.mouse.click(area.x + area.width / 2, area.y + area.height / 2)
        await expect(page).toHaveURL(new RegExp(`/profile/${id}`))
      }
    })
  }

  const MEMBER = {
    id: 'd2000000-0000-4000-8000-0000000000a1',
    userId: USERS.hr.id,
    displayName: USERS.hr.displayName,
    email: USERS.hr.email,
    avatarUrl: null,
    avatarDocumentId: null,
    role: 'HR',
    joinedAt: '2026-01-10T00:00:00.000Z',
    leftAt: null,
  }

  /** A row of `GET /users`: someone the lists of the team tab can offer. */
  const person = (n: number, over: Record<string, unknown>) => ({
    ...USERS.hr,
    id: `c1000000-0000-4000-8000-00000000000${n}`,
    locale: undefined,
    updatedAt: undefined,
    walletUsdtErc20: null,
    walletUsdtLabel: null,
    bankUahRecipient: null,
    bankUahIban: null,
    bankUahRnokpp: null,
    bankUahBankName: null,
    dropSharePercent: null,
    archivedAt: null,
    adminNote: null,
    ...over,
  })

  test.describe('by touch', () => {
    test.use({ hasTouch: true })

    for (const width of [320, 375]) {
      test(`${width}px: a double tap in the list of people adds one person`, async ({
        asAdmin: page,
      }) => {
        const people = ['Гай', 'Кос', 'Рак', 'Лис'].map((name, i) =>
          person(i, { displayName: `Леся ${name}` }),
        )
        const added: string[] = []
        await page.route(new RegExp(`${API_RE}/users(\\?.*)?$`), (r) =>
          jsonValid(r, userProfileSchema.array(), people),
        )
        await serve(page, (r) =>
          giveDetail(r, {
            members: added.map((userId, i) => ({
              ...MEMBER,
              id: `c2000000-0000-4000-8000-00000000000${i}`,
              userId,
              displayName: `Додано ${i}`,
            })),
          }),
        )
        await page.route(`${API_GLOB}/projects/${DETAIL_ID}/members`, (r) => {
          added.push((r.request().postDataJSON() as { userId: string }).userId)
          return giveDetail(r)
        })
        await page.setViewportSize({ width, height: 700 })
        await open(page)
        await page.getByTestId('tab-members').click()
        await page.getByTestId('add-member-btn').tap()
        const buttons = page.getByTestId('add-member-dialog').getByRole('button')
        await expect(buttons).toHaveCount(4)
        // The second row: whatever way the list moves, another row comes under the finger.
        const { x, y } = await pointAtRest(buttons.nth(1))
        await page.waitForTimeout(600)
        const tap = () => page.touchscreen.tap(x, y)
        await tap()
        await expect(buttons).toHaveCount(3)
        await tap()
        await page.waitForTimeout(150)
        await tap()
        await page.waitForTimeout(600)
        expect(added).toHaveLength(1)
        // A person who has read the list adds the next one.
        await buttons.first().tap()
        await expect(buttons).toHaveCount(2)
        expect(added).toHaveLength(2)
      })
    }
  })

  test.describe('the tap that closed a question or a sheet', () => {
    test.use({ hasTouch: true })

    for (const width of [320, 375])
      test(`${width}px: a finger that is down while the question about money comes answers nothing`, async ({
        asAdmin: page,
      }) => {
        const patches: string[] = []
        let read = Promise.resolve()
        await serve(page, async (r) => {
          if (r.request().method() === 'PATCH') patches.push('PATCH')
          await read
          return giveDetail(r)
        })
        await page.setViewportSize({ width, height: 700 })
        await open(page)
        await page.getByTestId('project-actions').click()
        await page.getByTestId('project-edit-button').click()
        await page.getByRole('dialog').getByPlaceholder('5000').fill('6100')
        const submit = page.getByTestId('project-form-submit')
        const at = await pointAtRest(submit)
        await page.waitForTimeout(600)
        const answer = gate()
        read = answer.promise
        await page.touchscreen.tap(at.x, at.y)
        await holdWhile(page, at, async () => {
          answer.resolve()
          await expect(page.getByRole('alertdialog')).toBeVisible()
        })
        await expect(page.getByRole('alertdialog')).toBeVisible()
        expect(patches).toEqual([])
      })

    const ID = 'c3000000-0000-4000-8000-000000000001'
    const PASSWORD = {
      id: ID,
      projectId: DETAIL_ID,
      label: 'GitHub',
      login: 'demo',
      url: null,
      notes: null,
      createdAt: '2026-01-15T00:00:00.000Z',
      updatedAt: '2026-01-15T00:00:00.000Z',
    }
    const drop = person(9, { role: 'DROP', displayName: 'Остап Дроп' })
    const hr = person(8, { displayName: 'Леся Гай' })
    const menu = async (page: Page, item: string) => {
      await page.getByTestId('project-actions').click()
      await page.getByTestId(item).click()
    }
    const members = (page: Page) => page.getByTestId('tab-members').click()
    const editName = async (page: Page) => {
      await menu(page, 'project-edit-button')
      await page.getByRole('dialog').getByPlaceholder('AI Platform v2').fill('Інша назва')
    }
    const SHUT: {
      name: string
      over?: Record<string, unknown>
      /** Closes without a write. */
      isSilent?: true
      /** Opens it and returns the button that closes it. */
      opener: (page: Page) => Promise<Locator>
    }[] = [
      {
        name: 'the edit form, saved',
        opener: async (page) => {
          await editName(page)
          return page.getByTestId('project-form-submit')
        },
      },
      {
        name: 'the edit form, left',
        isSilent: true,
        opener: async (page) => {
          await menu(page, 'project-edit-button')
          return page.getByTestId('project-form-cancel')
        },
      },
      {
        name: 'the question about typed text',
        isSilent: true,
        opener: async (page) => {
          await editName(page)
          await page.getByTestId('project-form-cancel').click()
          return page.getByTestId('project-form-discard-act')
        },
      },
      {
        name: 'the question about new money',
        opener: async (page) => {
          await menu(page, 'project-edit-button')
          await page.getByRole('dialog').getByPlaceholder('5000').fill('2700')
          await page.getByTestId('project-form-submit').click()
          return page.getByTestId('project-money-confirm-act')
        },
      },
      {
        name: 'the archive',
        opener: async (page) => {
          await menu(page, 'project-archive-button')
          await page.getByTestId('archive-confirm-input').fill(DETAIL.name)
          return page.getByTestId('archive-confirm-submit')
        },
      },
      {
        name: 'the restore of a pair',
        over: { archivedAt: '2026-05-10T00:00:00.000Z' },
        opener: async (page) => {
          await page.getByTestId('project-unarchive-button').click()
          return page.getByTestId('cascade-unarchive-confirm')
        },
      },
      {
        name: 'the list of people',
        isSilent: true,
        opener: async (page) => {
          await members(page)
          await page.getByTestId('add-member-btn').click()
          return page.getByRole('dialog').getByRole('button', { name: 'Закрити', exact: true })
        },
      },
      {
        name: 'a removed member',
        over: { members: [MEMBER] },
        opener: async (page) => {
          await members(page)
          await page.getByTestId('remove-member-btn').click()
          return page.getByTestId('remove-member-dialog-act')
        },
      },
      {
        name: 'a chosen drop',
        over: { dropId: null, members: [MEMBER] },
        opener: async (page) => {
          await members(page)
          await page.getByTestId('attach-drop-btn').click()
          return page.getByTestId(`assign-drop-btn-${drop.id}`)
        },
      },
      {
        name: 'a removed drop',
        opener: async (page) => {
          await members(page)
          await page.getByTestId('detach-drop-btn').click()
          return page.getByTestId('detach-drop-confirm-btn')
        },
      },
      {
        name: 'a proposal taken back',
        over: { pendingSeniorShare: WAITING_SHARE },
        opener: async (page) => {
          await page.getByTestId('cancel-pending-share-project').click()
          return page.getByTestId('cancel-pending-share-confirm-button-project')
        },
      },
      {
        name: 'a new password',
        opener: async (page) => {
          await page.getByTestId('credentials-add-btn').click()
          const form = page.getByTestId('credentials-dialog')
          await form.getByTestId('credentials-input-label').fill('Пошта')
          await form.getByTestId('credentials-input-password').fill('not-a-real-one')
          return form.getByTestId('credentials-dialog-submit')
        },
      },
      {
        name: 'a deleted password',
        opener: async (page) => {
          await page.getByTestId(`credentials-delete-btn-${ID}`).click()
          return page
            .getByTestId('credentials-delete-confirm')
            .getByRole('button', { name: 'Видалити', exact: true })
        },
      },
    ]
    /** Every write is answered after `slow` ms. */
    const answerWrites = async (page: Page, over: Record<string, unknown>, slow: () => number) => {
      await serveImpact(page)
      await serve(page, (r) => giveDetail(r, over))
      await page.route(new RegExp(`${API_RE}/users(\\?.*)?$`), (r) =>
        jsonValid(r, userProfileSchema.array(), [drop, hr]),
      )
      await page.route(new RegExp(`${API_RE}/projects/${DETAIL_ID}(/.*)?(\\?.*)?$`), async (r) => {
        const { pathname, search } = new URL(r.request().url())
        const isRead = r.request().method() === 'GET'
        if (!isRead) await new Promise((done) => setTimeout(done, slow()))
        if (pathname.includes('/credentials'))
          return isRead
            ? jsonValid(r, projectCredentialSchema.array(), [PASSWORD])
            : jsonValid(r, projectCredentialSchema, PASSWORD)
        if (isRead) return r.fallback()
        if (pathname.endsWith('/unarchive') && !search)
          return jsonValid(
            r,
            cascadeRequiredErrorSchema,
            {
              requiresCascade: true,
              entities: [{ type: 'user', id: USERS.senior.id, name: USERS.senior.displayName }],
            },
            409,
          )
        return giveDetail(r, over)
      })
    }

    for (const width of [320, 375])
      for (const { name, over = {}, opener } of SHUT)
        test(`${width}px, ${name}: its second tap presses nothing behind`, async ({
          asAdmin: page,
        }) => {
          test.slow()
          let slow = 0
          await answerWrites(page, over, () => slow)
          await page.setViewportSize({ width, height: 700 })
          for (const [wait, gap] of [
            [0, 100],
            [200, 250],
            [0, 450],
            [200, 600],
          ] as const) {
            slow = wait
            await open(page)
            await expect(page.getByTestId('project-details')).toBeVisible()
            const { heard, after, due } = await tapAgainAfterClose(await opener(page), gap)
            const what = `${gap} ms after the close (really ${Math.round(after)}), answer ${wait} ms`
            expect.soft(heard, what).toBe(due)
          }
        })

    for (const { name, over = {}, opener } of SHUT.filter((box) => !box.isSilent))
      test(`${name}: an answered press sends nothing more`, async ({ asAdmin: page }) => {
        let slow = 0
        await answerWrites(page, over, () => slow)
        const writes = writesOf(page)
        await page.setViewportSize({ width: 375, height: 700 })
        for (const [wait, second] of [
          [0, 'at once'],
          [15, 'at once'],
          [100, 'with the answer'],
        ] as const) {
          slow = wait
          await open(page)
          await expect(page.getByTestId('project-details')).toBeVisible()
          const button = await opener(page)
          writes.length = 0
          await pressTwice(button, second)
          expect.soft(writes, `a press ${second}, answer ${wait} ms`).toHaveLength(1)
        }
      })

    for (const width of [320, 375])
      test(`${width}px: a second tap on a refused share approves nothing`, async ({
        asSenior: page,
      }) => {
        test.slow()
        let slow = 0
        await answerWrites(page, { pendingSeniorShare: WAITING_SHARE }, () => slow)
        const writes = writesOf(page)
        await page.setViewportSize({ width, height: 700 })
        for (const [wait, gap] of [0, 200].flatMap((ms) => [100, 250, 450].map((g) => [ms, g]))) {
          slow = wait!
          await open(page)
          await pressOnceRead(page.getByTestId('pending-share-reject-button'))
          await page.getByTestId('pending-share-reject-reason').fill('Домовлялися інакше')
          writes.length = 0
          const act = page.getByTestId('pending-share-reject-confirm')
          const { heard, after, due } = await tapAgainAfterClose(act, gap!)
          const what = `${gap} ms after the close (really ${Math.round(after)}), answer ${wait} ms`
          expect.soft(heard, what).toBe(due)
          expect.soft(writes, what).toEqual([`POST /projects/${DETAIL_ID}/senior-share/reject`])
        }
      })
  })

  test('the page under a list of drops that has just closed takes no press at once', async ({
    asAdmin: page,
  }) => {
    const drop = person(9, { role: 'DROP', displayName: 'Остап Дроп' })
    await page.route(new RegExp(`${API_RE}/users(\\?.*)?$`), (r) =>
      jsonValid(r, userProfileSchema.array(), [drop]),
    )
    await serve(page, (r) => giveDetail(r, { dropId: null, members: [MEMBER] }))
    await page.route(`${API_GLOB}/projects/${DETAIL_ID}`, (r) =>
      r.request().method() === 'PATCH' ? giveDetail(r) : r.fallback(),
    )
    await page.setViewportSize({ width: 375, height: 700 })
    await open(page)
    await page.getByTestId('tab-members').click()
    await page.getByTestId('attach-drop-btn').click()
    const assign = page.getByTestId(`assign-drop-btn-${drop.id}`)
    await expect(assign).toBeVisible()
    const early = pressEarly(page, 'remove-member-btn', '[role="dialog"][data-state="open"]')
    await pressOnceRead(assign)
    await early
    await expect(page.getByTestId('remove-member-dialog')).toHaveCount(0)
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await pressOnceRead(page.getByTestId('remove-member-btn').first())
    await expect(page.getByTestId('remove-member-dialog')).toBeVisible()
  })

  test('a slow page counts the time of a question from its first frame', async ({
    asAdmin: page,
  }) => {
    await serve(page, (r) => giveDetail(r))
    await page.setViewportSize({ width: 375, height: 800 })
    await open(page)
    const save = await editRate(page, '2700')
    const writes = writesOf(page)
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 20 })
    /** Presses 440 ms after the frame that drew the question; says when the press came. */
    const pressed = page.evaluate(
      () =>
        new Promise<number>((done) => {
          const find = () =>
            document.querySelector<HTMLElement>('[data-testid="project-money-confirm-act"]')
          const look = () => {
            if (!find()) return requestAnimationFrame(look)
            return requestAnimationFrame(() => {
              const drawn = performance.now()
              setTimeout(() => {
                const act = find()!
                const late = performance.now() - drawn
                if (late < 490) {
                  act.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
                  act.click()
                }
                done(late)
              }, 440)
            })
          }
          look()
        }),
    )
    await save.click()
    expect(await pressed, 'ms after the question was drawn').toBeLessThan(490)
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 })
    await page.waitForTimeout(300)
    expect(writes).toEqual([])
    await expect(page.getByTestId('project-money-confirm')).toBeVisible()
  })

  test('320px: the name of a project keeps its words whole beside the menu', async ({
    asAdmin: page,
  }) => {
    const name = 'Платформа документообмінювання для складів'
    await serve(page, (r) => giveDetail(r, { name }))
    await page.setViewportSize({ width: 320, height: 800 })
    await open(page)
    const text = page.getByTestId('project-identity').getByText(name, { exact: true })
    await expect(text).toBeVisible()
    await settled(page)
    expect(await brokenWords(text)).toEqual([])
    await expect(page.getByTestId('project-hero-actions')).toBeInViewport()
    expect(await nothingCut(page)(320)).toBeUndefined()
  })

  test('a pending share: its cancel button has room for a wider font and for a finger', async ({
    asAdmin: page,
  }) => {
    await serve(page, (r) => giveDetail(r, { pendingSeniorShare: WAITING_SHARE }))
    await open(page)
    await expect(page.getByTestId('project-details')).toBeVisible()
    // Fonts differ from machine to machine: this one is wider than any of them.
    await page.addStyleTag({ content: '* { letter-spacing: 0.06em !important }' })
    for (const tab of ['overview', 'finance']) {
      await page.getByTestId(`tab-${tab}`).click()
      await expect(page.getByTestId(`tab-${tab}`)).toHaveAttribute('aria-current', 'page')
      const cancel = page.getByTestId('cancel-pending-share-project')
      await onEveryWidth(page, `detail-${tab}-wide-font`, scroller(page), async (width) => {
        await nothingCut(page)(width)
        const height = (await cancel.boundingBox())?.height
        expect(height, `cancel button at ${width}`).toBe(width < 1024 ? 44 : 32)
      })
    }
  })

  test('detail-archived: fits every width', async ({ asAdmin: page }) => {
    await serve(page, (r) => giveDetail(r, { archivedAt: '2026-05-10T00:00:00.000Z' }))
    await open(page)
    await expect(page.getByTestId('project-unarchive-button')).toBeVisible()
    await onEveryWidth(page, 'detail-archived', scroller(page), nothingCut(page))
  })

  test('detail-archived: the name keeps the room it needs beside the way back', async ({
    asAdmin: page,
  }) => {
    await serve(page, (r) => giveDetail(r, { archivedAt: '2026-05-10T00:00:00.000Z' }))
    await open(page)
    const name = page.getByTestId('project-identity').getByRole('heading', { level: 1 })
    await expect(name).toBeVisible()
    await page.evaluate(() => document.fonts.ready.then(() => undefined))
    for (const width of [320, 375]) {
      await page.setViewportSize({ width, height: 900 })
      // «International» is the longest word: with less room it breaks into pieces.
      // The side menu folds after the resize, so the width is read until it stands.
      await expect
        .poll(async () => (await name.boundingBox())?.width, { message: `name at ${width}` })
        .toBeGreaterThan(150)
    }
  })

  test('detail: the company in the facts keeps its words whole on the narrowest phones', async ({
    asAdmin: page,
  }) => {
    const companyName = 'Довгоназванська Міжрегіональна Компанія'
    await serve(page, (r) => giveDetail(r, { companyName }))
    await open(page)
    const value = page.getByTestId('project-details').getByRole('definition').first()
    await expect(value).toHaveText(companyName)
    for (const width of [320, 360, 375]) {
      await page.setViewportSize({ width, height: 900 })
      await settled(page)
      expect(await brokenWords(value), `at ${width}`).toEqual([])
    }
  })

  test('detail: no word of a label breaks into pieces on the narrowest phone', async ({
    asAdmin: page,
  }) => {
    await serve(page, (r) => giveDetail(r))
    await page.setViewportSize({ width: 320, height: 900 })
    await open(page)
    const labels = page.getByTestId('project-info-row').locator('dt')
    await expect(
      labels.filter({ hasText: assertInCatalog(uk, 'Корпоративна техніка') }),
    ).toBeVisible()
    await page.evaluate(() => document.fonts.ready.then(() => undefined))
    const broken = await labels.evaluateAll((all) =>
      all.flatMap((label) => {
        const walker = document.createTreeWalker(label, NodeFilter.SHOW_TEXT)
        const words: string[] = []
        while (walker.nextNode()) {
          const text = walker.currentNode.textContent ?? ''
          for (const word of text.matchAll(/\S+/g)) {
            const range = document.createRange()
            range.setStart(walker.currentNode, word.index)
            range.setEnd(walker.currentNode, word.index + word[0].length)
            if (range.getClientRects().length > 1) words.push(word[0])
          }
        }
        return words
      }),
    )
    expect(broken).toEqual([])
  })

  for (const locale of ['uk', 'en'] as const)
    for (const [people, count] of [
      ['somebody', 1],
      ['nobody', 0],
    ] as const)
      test(`detail-${people}-to-add, ${locale}: the heading and its button do not push each other out`, async ({
        asAdmin: page,
      }) => {
        await mockAuthAs(page, { ...USERS.admin, locale })
        await page.route(new RegExp(`${API_RE}/users$`), (r) =>
          jsonValid(r, userProfileSchema.array(), [person(1, {})].slice(0, count)),
        )
        await serve(page, (r) => giveDetail(r))
        await page.setViewportSize({ width: 375, height: 900 })
        await open(page)
        await page.getByTestId('tab-members').click()
        const card = page.getByTestId('effective-team-card')
        await expect(card.locator('#project-nobody-to-add')).toHaveCount(1 - count)
        await expect(card.getByTestId('add-member-btn')).toBeVisible()
        await page.evaluate(() => document.fonts.ready.then(() => undefined))
        const measure = () =>
          card.evaluate((el) => {
            const heading = el.querySelector('h2')!
            const button = el.querySelector('[data-testid="add-member-btn"]')!
            const [h, b] = [heading.getBoundingClientRect(), button.getBoundingClientRect()]
            return {
              cut: el.scrollWidth - el.clientWidth,
              word: heading.scrollWidth - heading.clientWidth,
              touching: b.x < h.right && b.y < h.bottom - 0.5,
              beside: b.y < h.bottom - 0.5,
            }
          })
        const fits = { cut: 0, word: 0, touching: false }
        // Another system draws the same font a little wider: the letters stand further apart there.
        for (const wider of [0, 0.4, 1.5]) {
          await card.evaluate((el, px) => {
            for (const part of el.querySelectorAll<HTMLElement>('h2, button, p')) {
              part.style.letterSpacing = ''
              const own = parseFloat(getComputedStyle(part).letterSpacing) || 0
              part.style.letterSpacing = `${own + px}px`
            }
          }, wider)
          for (const width of [320, 375]) {
            await page.setViewportSize({ width, height: 900 })
            const { beside, ...room } = await measure()
            expect(room, `at ${width}, letters ${wider} px wider`).toEqual(fits)
            expect(beside || width < 375 || wider > 1, `beside at ${width}, ${wider}`).toBe(true)
          }
        }
      })

  test('detail-share-banner: the senior reads both numbers on every width', async ({
    asSenior: page,
  }) => {
    await serve(page, (r) => giveDetail(r, { pendingSeniorShare: WAITING_SHARE }))
    await open(page)
    await expect(page.getByTestId('pending-share-becomes')).toHaveText('30%')
    await onEveryWidth(page, 'detail-share-banner', scroller(page), nothingCut(page))
  })

  const FAILURES: [name: string, testId: string, reply: (r: Route) => unknown][] = [
    ['detail-loading', 'project-detail-skeleton', () => new Promise(() => {})],
    ['detail-error', 'project-load-error', (r) => refuse(r, 500)],
    ['detail-not-found', 'project-not-found', (r) => refuse(r, 404)],
  ]
  for (const [name, testId, reply] of FAILURES) {
    test(`${name}: fits every width`, async ({ asAdmin: page }) => {
      await serve(page, reply)
      await open(page)
      await expect(page.getByTestId(testId)).toBeVisible({ timeout: 20_000 })
      await onEveryWidth(page, name, page.getByTestId('app-content'))
    })
  }

  test('failed transactions do not take the page down, and can be asked for again', async ({
    asAdmin: page,
  }) => {
    let fail = true
    await serve(page, (r) => giveDetail(r))
    await page.route(new RegExp(`${API_RE}/transactions(\\?.*)?$`), (r) =>
      fail ? refuse(r, 500) : jsonValid(r, transactionSchema.array(), []),
    )
    await open(page)
    await page.getByTestId('tab-finance').click()
    const failure = page.getByTestId('project-transactions-error')
    await expect(failure).toBeVisible({ timeout: 20_000 })
    await expect(page.getByTestId('project-drop-distribution')).toBeVisible()
    await onEveryWidth(page, 'detail-finance-error', scroller(page), nothingCut(page))
    fail = false
    await failure.getByRole('button', { name: assertInCatalog(uk, 'Повторити') }).click()
    await expect(failure).toHaveCount(0)
  })

  const openDetail = async (page: Page, over: Record<string, unknown> = {}) => {
    await serve(page, (r) => giveDetail(r, over))
    await page.setViewportSize({ width: 1440, height: 900 })
    await open(page)
    await expect(page.getByTestId('project-details')).toBeVisible()
  }

  test('edit-form: a new rate shows both sums and is sent only after a yes', async ({
    asAdmin: page,
  }) => {
    const patches: unknown[] = []
    await openDetail(page)
    await page.route(`${API_GLOB}/projects/${DETAIL_ID}`, (r) => {
      if (r.request().method() !== 'PATCH') return r.fallback()
      patches.push(r.request().postDataJSON())
      return giveDetail(r, { rate: 2700 })
    })
    await page.getByTestId('project-edit-button').click()
    const dialog = page.getByRole('dialog')
    await onEveryWidth(page, 'edit-form', dialog)
    await page.setViewportSize({ width: 1440, height: 900 })
    await dialog.getByPlaceholder('5000').fill('2700')
    await dialog.getByTestId('project-form-submit').click()
    const question = page.getByTestId('project-money-confirm')
    await expect(question.getByTestId('becomes-rate')).toContainText('2 700')
    await onEveryWidth(page, 'edit-money-confirm', question)
    expect(patches).toHaveLength(0)
    await pressOnceRead(question.getByTestId('project-money-confirm-act'))
    await expect(page.getByTestId('project-form')).toHaveCount(0)
    expect(patches).toEqual([{ rate: 2700, currency: 'USDT' }])
  })

  test('archive-confirm: starts with the name and archives only once it is typed', async ({
    asAdmin: page,
  }) => {
    let deletes = 0
    await serveImpact(page)
    await openDetail(page)
    await page.route(`${API_GLOB}/projects/${DETAIL_ID}`, (r) => {
      if (r.request().method() !== 'DELETE') return r.fallback()
      deletes += 1
      return giveDetail(r, { archivedAt: '2026-05-10T00:00:00.000Z' })
    })
    await page.getByTestId('project-archive-button').click()
    const question = page.getByTestId('project-archive-dialog')
    const name = question.getByTestId('archive-confirm-input')
    await expect(name).toBeFocused()
    await onEveryWidth(page, 'archive-confirm', question)
    // A real press waits for the button to be free: the event goes past that wait.
    await question.getByTestId('archive-confirm-submit').dispatchEvent('click')
    expect(deletes).toBe(0)
    await name.fill(DETAIL.name)
    await pressOnceRead(question.getByTestId('archive-confirm-submit'))
    await expect(question).toHaveCount(0)
    expect(deletes).toBe(1)
  })

  /** The writes of the page, as «METHOD path»; reads are answered by `serve`. */
  const writesOf = (page: Page) => {
    const writes: string[] = []
    page.on('request', (r) => {
      if (r.method() !== 'GET' && r.url().includes('/api/projects/'))
        writes.push(`${r.method()} ${new URL(r.url()).pathname.replace(/^.*\/api/, '')}`)
    })
    return writes
  }
  const editRate = async (page: Page, rate: string) => {
    await page.getByTestId('project-actions').click()
    await page.getByTestId('project-edit-button').click()
    const form = page.getByRole('dialog')
    await form.getByPlaceholder('5000').fill(rate)
    return form.getByTestId('project-form-submit')
  }
  const QUESTIONS: {
    name: string
    act: string
    over?: Record<string, unknown>
    /** Does everything but the press that brings the question, and returns the button for that one. */
    opener: (page: Page) => Promise<Locator>
  }[] = [
    {
      name: 'new money',
      act: 'project-money-confirm-act',
      opener: (page) => editRate(page, '2700'),
    },
    {
      name: 'a form left with text in it',
      act: 'project-form-discard-act',
      opener: async (page) => {
        await editRate(page, '2700')
        return page.getByTestId('project-form-cancel')
      },
    },
    {
      name: 'a member',
      act: 'remove-member-dialog-act',
      over: { members: [MEMBER] },
      opener: async (page) => {
        await page.getByTestId('tab-members').click()
        return page.getByTestId('remove-member-btn')
      },
    },
    {
      name: 'a drop',
      act: 'detach-drop-confirm-btn',
      opener: async (page) => {
        await page.getByTestId('tab-members').click()
        return page.getByTestId('detach-drop-btn')
      },
    },
    {
      name: 'a proposal taken back',
      act: 'cancel-pending-share-confirm-button-project',
      over: { pendingSeniorShare: WAITING_SHARE },
      opener: (page) => Promise.resolve(page.getByTestId('cancel-pending-share-project')),
    },
  ]
  for (const width of [320, 375]) {
    for (const { name, act, over = {}, opener } of QUESTIONS) {
      test(`${width}px, ${name}: a press in the first half second answers nothing, a later one does`, async ({
        asAdmin: page,
      }) => {
        await serve(page, (r) => giveDetail(r, over))
        await page.route(`${API_GLOB}/projects/${DETAIL_ID}/senior-share/cancel`, (r) =>
          giveDetail(r),
        )
        await page.setViewportSize({ width, height: 800 })
        await open(page)
        await expect(page.getByTestId('project-details')).toBeVisible()
        const button = await opener(page)
        const writes = writesOf(page)
        const early = pressEarly(page, act)
        await button.click()
        await early
        await expect(page.getByTestId(act)).toBeVisible()
        await expect(page.getByTestId(act)).not.toHaveAttribute('aria-disabled')
        expect(writes).toEqual([])
        await pressOnceRead(page.getByTestId(act))
        await expect(page.getByTestId(act)).toHaveCount(0)
      })
    }

    test(`${width}px: a finger that presses «Зберегти» twice sends no new money`, async ({
      asAdmin: page,
    }) => {
      await serve(page, (r) => giveDetail(r))
      await page.setViewportSize({ width, height: 800 })
      await open(page)
      const save = await editRate(page, '2700')
      const writes = writesOf(page)
      const { x, y } = await pointAtRest(save)
      for (const delay of [0, 100, 250]) await page.mouse.click(x, y, { delay })
      const question = page.getByTestId('project-money-confirm')
      await expect(question).toBeVisible()
      expect(writes).toEqual([])
      // The further presses landed on the card or beside it: the focus is still on the way back.
      await expect(question.getByRole('button', { name: 'Скасувати' })).toBeFocused()
      await page.mouse.click(4, 4)
      await expect(question.getByRole('button', { name: 'Скасувати' })).toBeFocused()
      // Each sum stands on one line, with its currency.
      const cells = await question
        .getByTestId('becomes-rate')
        .getByRole('cell')
        .evaluateAll((all) => all.map((cell) => Math.round(cell.getBoundingClientRect().height)))
      expect(Math.max(...cells)).toBeLessThanOrEqual(28)
    })

    test(`${width}px: two long sums stand whole in the question about new money`, async ({
      asAdmin: page,
    }) => {
      await serve(page, (r) => giveDetail(r, { rate: 128000, currency: 'UAH' }))
      await page.setViewportSize({ width, height: 800 })
      await open(page)
      await (await editRate(page, '130000')).click()
      const question = page.getByTestId('project-money-confirm')
      const row = question.getByTestId('becomes-rate')
      await expect(row).toContainText(/128\s000\sUAH/)
      await expect(row).toContainText(/130\s000\sUAH/)
      const fit = await question.evaluate((card) => {
        const right = card.getBoundingClientRect().right
        const all = [card, ...card.querySelectorAll('*')]
        return {
          sideways: all.filter(
            (el) =>
              el.scrollWidth > el.clientWidth && /auto|scroll/.test(getComputedStyle(el).overflowX),
          ).length,
          cut: [...card.querySelectorAll('td, th')].filter(
            (cell) => cell.getBoundingClientRect().right > right,
          ).length,
        }
      })
      expect(fit).toEqual({ sideways: 0, cut: 0 })
      // The number itself never breaks; only at 320 px may its currency stand below it.
      const cells = await row
        .getByRole('cell')
        .evaluateAll((all) => all.map((cell) => Math.round(cell.getBoundingClientRect().height)))
      expect(Math.max(...cells)).toBeLessThanOrEqual(width < 360 ? 48 : 28)
    })

    test(`${width}px: the form of the menu has the focus, and gives it back`, async ({
      asAdmin: page,
    }) => {
      await serve(page, (r) => giveDetail(r))
      await page.setViewportSize({ width, height: 800 })
      await open(page)
      await page.getByTestId('project-actions').click()
      await page.getByTestId('project-edit-button').click()
      const form = page.getByRole('dialog')
      await expect(form).toBeVisible()
      await expect.poll(() => form.evaluate((el) => el.contains(document.activeElement))).toBe(true)
      await form.getByTestId('project-form-cancel').click()
      await expect(form).toHaveCount(0)
      await expect(page.getByTestId('project-actions')).toBeFocused()
    })

    test(`${width}px: the company is the title over the whole width`, async ({ asAdmin: page }) => {
      await serve(page, (r) => giveDetail(r))
      await page.setViewportSize({ width, height: 800 })
      await open(page)
      const title = page.getByRole('heading', { level: 1 })
      await expect(title).toHaveText(DETAIL.companyName)
      await page.evaluate(() => document.fonts.ready.then(() => undefined))
      const identity = (await page.getByTestId('project-identity').boundingBox())!
      const box = (await title.boundingBox())!
      expect(Math.abs(box.width - identity.width)).toBeLessThan(1)
      expect(await brokenWords(title)).toEqual([])
    })
  }

  test('a held Enter opens a question and does not answer it', async ({ asAdmin: page }) => {
    await openDetail(page, { pendingSeniorShare: WAITING_SHARE })
    const writes = writesOf(page)
    await page.getByTestId('cancel-pending-share-project').focus()
    // The second and later ones have `repeat`, as those of a held key.
    for (let i = 0; i < 12; i += 1) {
      await page.keyboard.down('Enter')
      await page.waitForTimeout(80)
    }
    await page.keyboard.up('Enter')
    const question = page.getByTestId('cancel-pending-share-confirm-project')
    await expect(question).toBeVisible()
    await expect(question.getByRole('button', { name: 'Залишити' })).toBeFocused()
    expect(writes).toEqual([])
    await page.keyboard.press('Enter')
    await expect(question).toHaveCount(0)
  })

  test('money somebody has changed meanwhile: the question shows it, and nothing is sent by itself', async ({
    asAdmin: page,
  }) => {
    let rate = 1500
    await serve(page, (r) => giveDetail(r, { rate }))
    await page.setViewportSize({ width: 375, height: 800 })
    await open(page)
    const save = await editRate(page, '2700')
    const writes = writesOf(page)
    rate = 1900
    await save.click()
    const row = page.getByTestId('becomes-rate')
    await expect(row).toContainText('1 900')
    await expect(row).toContainText('2 700')
    await expect(page.getByTestId('project-money-moved')).toBeVisible()
    expect(writes).toEqual([])
  })

  test('the focus stays on the page after a restore and after new money', async ({
    asAdmin: page,
  }) => {
    let archivedAt: string | null = '2026-05-10T00:00:00.000Z'
    await serve(page, (r) => giveDetail(r, { archivedAt }))
    await page.route(`${API_GLOB}/projects/${DETAIL_ID}/unarchive`, (r) => {
      archivedAt = null
      return giveDetail(r)
    })
    await page.route(`${API_GLOB}/projects/${DETAIL_ID}`, (r) =>
      r.request().method() === 'PATCH' ? giveDetail(r, { rate: 2700 }) : r.fallback(),
    )
    await page.setViewportSize({ width: 1440, height: 900 })
    await open(page)
    const focusIsLost = () => page.evaluate(() => document.activeElement === document.body)
    await page.getByTestId('project-unarchive-button').dblclick()
    await expect(page.getByTestId('project-edit-button')).toBeVisible()
    await expect(page.getByRole('heading', { level: 1 })).toBeFocused()

    await pressOnceRead(page.getByTestId('project-edit-button'))
    await page.getByRole('dialog').getByPlaceholder('5000').fill('2700')
    await page.getByTestId('project-form-submit').click()
    await pressOnceRead(page.getByTestId('project-money-confirm-act'))
    await expect(page.getByTestId('project-form')).toHaveCount(0)
    await expect.poll(focusIsLost).toBe(false)
  })

  for (const slow of [0, 400]) {
    test(`a second press on «Відновити» opens nothing and sends nothing (list ${slow} ms)`, async ({
      asAdmin: page,
    }) => {
      let archivedAt: string | null = '2026-05-10T00:00:00.000Z'
      await serve(page, async (r) => {
        await new Promise((done) => setTimeout(done, archivedAt ? 0 : slow))
        return giveDetail(r, { archivedAt })
      })
      await serveImpact(page)
      const restores: string[] = []
      await page.route(`${API_GLOB}/projects/${DETAIL_ID}/unarchive`, (r) => {
        restores.push(r.request().url())
        archivedAt = null
        return giveDetail(r)
      })
      await page.setViewportSize({ width: 1440, height: 900 })
      await open(page)
      const button = page.getByTestId('project-unarchive-button')
      const box = (await button.boundingBox())!
      const early = pressEarly(page, 'project-archive-button')
      await button.click()
      for (const pause of [0, 100, 150, 200]) {
        await page.waitForTimeout(pause)
        await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
      }
      await early
      expect(restores).toHaveLength(1)
      await expect(page.getByTestId('project-archive-dialog')).toHaveCount(0)
      await pressOnceRead(page.getByTestId('project-archive-button'))
      await expect(page.getByTestId('project-archive-dialog')).toBeVisible()
    })
  }

  test('the question about a proposal names the project on one line from a tablet up', async ({
    asAdmin: page,
  }) => {
    await openDetail(page, { pendingSeniorShare: WAITING_SHARE, companyName: 'Northwind Labs' })
    await page.getByTestId('cancel-pending-share-project').click()
    const label = page
      .getByTestId('cancel-pending-share-numbers-project')
      .getByRole('rowheader', { name: 'Частка сеньйора, Northwind Labs' })
    for (const width of [768, 1024, 1440]) {
      await page.setViewportSize({ width, height: 900 })
      // The question mounts anew when the width changes its kind.
      await expect
        .poll(async () => (await label.boundingBox())?.height ?? Infinity, {
          message: `at ${width}`,
        })
        .toBeLessThanOrEqual(28)
    }
  })
})

test.describe('Decisions that move up', () => {
  const answers = (id: string) => `project-approval-approve-${id}`
  const [FIRST, SECOND] = [listRow(3, { status: 'DRAFT' }), listRow(4, { status: 'DRAFT' })]
  const approvals = async (page: Page) => {
    const left = [FIRST, SECOND]
    const posts: string[] = []
    await page.route(new RegExp(`${API_RE}/projects/[^/]+/approve$`), (r) => {
      const id = r.request().url().split('/').at(-2)!
      posts.push(id)
      left.splice(0, left.length, ...left.filter((row) => row.id !== id))
      return jsonValid(r, projectSchema, { ...FIRST, id, status: 'ACTIVE' })
    })
    return { left, posts }
  }

  for (const width of [375, 1440]) {
    test(`${width}px: a decision is sent once, however long its row stays`, async ({
      asSenior: page,
    }) => {
      const { left, posts } = await approvals(page)
      await page.route(new RegExp(`${API_RE}/projects(\\?.*)?$`), async (r) => {
        if (r.request().method() !== 'GET') return r.fallback()
        const rows = [...left]
        await new Promise((done) => setTimeout(done, posts.length ? 600 : 0))
        return giveList(r, rows)
      })
      await page.setViewportSize({ width, height: 800 })
      await page.goto('/projects?status=PENDING')
      const first = page.getByTestId(answers(FIRST.id))
      await expect(first).toBeVisible()
      const box = (await first.boundingBox())!
      for (const pause of [0, 60, 40, 150, 200]) {
        await page.waitForTimeout(pause)
        await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
      }
      await expect(first).toHaveCount(0)
      expect(posts).toEqual([FIRST.id])
    })
  }

  const pendingItem = (row: { id: string }) => ({
    kind: 'PROJECT_APPROVAL',
    subjectType: 'PROJECT',
    subjectId: row.id,
    approvalId: row.id,
    titleKind: 'PROJECT_APPROVAL',
    titleParams: { projectName: `Acme ${row.id.slice(-1)}` },
    actions: ['approve', 'reject', 'open'],
    createdAt: '2026-05-10T00:00:00.000Z',
    link: `/projects/${row.id}`,
    proposedBy: 'Ihor Demo',
    viewerSharePercent: 30,
    seniorName: null,
  })

  test.describe('by touch', () => {
    test.use({ hasTouch: true })
    const MANY = Array.from({ length: 16 }, (_, n) => listRow(n, { status: 'DRAFT' }))
    /** Scrolls «Підтвердити» of another row under a place of the sheet; the point it can be hit at. */
    const approvalBehind = async (page: Page, room: Locator, at: { x: number; y: number }) => {
      const { x: left, width } = (await room.boundingBox())!
      const x = await page.evaluate(
        ({ x, y, own }) => {
          const others = [
            ...document.querySelectorAll<HTMLElement>('[data-testid^="project-approval-approve-"]'),
          ].filter((el) => !el.dataset['testid']!.endsWith(own))
          const middle = (el: HTMLElement) => {
            const box = el.getBoundingClientRect()
            return box.y + box.height / 2
          }
          let scroller = others[0]!.parentElement!
          while (!/auto|scroll/.test(getComputedStyle(scroller).overflowY))
            scroller = scroller.parentElement!
          const next = others.find((el) => middle(el) > y) ?? others.at(-1)!
          scroller.scrollTop += middle(next) - y
          const box = next.getBoundingClientRect()
          if (y <= box.top || y >= box.bottom) return -1
          return x > box.left && x < box.right ? x : box.x + box.width / 2
        },
        { ...at, own: MANY[7]!.id },
      )
      expect(x, 'an approval behind the place').toBeGreaterThan(left + 4)
      expect(x, 'an approval behind the place').toBeLessThan(left + width - 4)
      return { x, y: at.y }
    }
    /** The reads and the answers wait for `slow` ms, or an answer for its own `gate`. */
    const manyApprovals = async (page: Page) => {
      const state = { slow: 0, left: MANY, posts: [] as string[], gate: Promise.resolve() }
      const pause = () => new Promise((done) => setTimeout(done, state.slow))
      await page.route(new RegExp(`${API_RE}/projects(\\?.*)?$`), async (r) => {
        if (r.request().method() !== 'GET') return r.fallback()
        await pause()
        return giveList(r, state.left)
      })
      await page.route(new RegExp(`${API_RE}/pending(\\?.*)?$`), async (r) => {
        await pause()
        return jsonValid(r, pendingResponseSchema, {
          mine: state.left.map(pendingItem),
          proposedByMe: [],
        })
      })
      await page.route(new RegExp(`${API_RE}/projects/[^/]+/(approve|reject)$`), async (r) => {
        const [id, answer] = r.request().url().split('/').slice(-2)
        state.posts.push(answer!)
        await Promise.all([pause(), state.gate])
        state.left = state.left.filter((row) => row.id !== id)
        return jsonValid(r, projectSchema, { ...FIRST, id, status: 'ACTIVE' })
      })
      return state
    }
    const openRefusal = async (page: Page) => {
      await pressOnceRead(page.getByTestId(`project-approval-reject-${MANY[7]!.id}`))
      return page.getByTestId('project-approval-reject-submit')
    }

    for (const width of [320, 375])
      for (const url of ['/', '/pending', '/projects?status=PENDING'])
        test(`${width}px, ${url}: a second tap on a sent refusal approves no other project`, async ({
          asSenior: page,
        }) => {
          test.slow()
          const state = await manyApprovals(page)
          const { posts } = state
          await page.setViewportSize({ width, height: 700 })
          for (const [wait, gap] of [0, 200].flatMap((ms) =>
            [100, 250, 450, 600].map((g) => [ms, g]),
          )) {
            state.slow = wait!
            state.left = MANY
            posts.length = 0
            await page.goto(url)
            const submit = await openRefusal(page)
            await page.getByTestId('project-approval-reject-reason').fill('Немає бюджету')
            const at = await pointAtRest(submit)
            const place = await approvalBehind(page, submit, at)
            const { heard, after, due } = await tapAgainAfterClose(submit, gap!, place)
            const what = `${gap} ms after the close (really ${Math.round(after)}), answer ${wait} ms`
            expect.soft(heard, what).toBe(due)
            // A tap that counts may answer the other row; one that does not sends nothing.
            expect.soft(due ? posts.slice(0, 1) : posts, what).toEqual(['reject'])
          }
        })

    for (const width of [320, 375])
      for (const url of ['/', '/pending', '/projects?status=PENDING']) {
        for (const [late, closing] of [
          ['as it closes', '[role=dialog][data-state=open]'],
          ['when it has gone', '[role=dialog]'],
        ] as const)
          test(`${width}px, ${url}: a finger that is down while the refusal closes, lifted ${late}, approves nothing`, async ({
            asSenior: page,
          }) => {
            const state = await manyApprovals(page)
            await page.setViewportSize({ width, height: 700 })
            await page.goto(url)
            const submit = await openRefusal(page)
            await page.getByTestId('project-approval-reject-reason').fill('Немає бюджету')
            const place = await approvalBehind(page, submit, await pointAtRest(submit))
            await page.waitForTimeout(600)
            const answer = gate()
            state.gate = answer.promise
            // The list is read again later than the sheet closes.
            state.slow = 700
            await page.touchscreen.tap(place.x, place.y)
            await expect.poll(() => state.posts).toEqual(['reject'])
            await holdWhile(page, place, async () => {
              answer.resolve()
              await expect(page.locator(closing)).toHaveCount(0)
            })
            expect(state.posts).toEqual(['reject'])
          })

        test(`${width}px, ${url}: a finger that is down while a decision leaves answers no other one`, async ({
          asSenior: page,
        }) => {
          const state = await manyApprovals(page)
          await page.setViewportSize({ width, height: 700 })
          await page.goto(url)
          const own = page.getByTestId(answers(MANY[0]!.id))
          await expect(own).toBeVisible()
          await page.waitForTimeout(600)
          const at = await pointAtRest(own)
          const answer = gate()
          state.gate = answer.promise
          await page.touchscreen.tap(at.x, at.y)
          await expect.poll(() => state.posts).toEqual(['approve'])
          await holdWhile(page, at, async () => {
            answer.resolve()
            await expect(own).toHaveCount(0)
            await expect
              .poll(() =>
                page.evaluate(
                  ({ x, y }) =>
                    document
                      .elementFromPoint(x, y)
                      ?.closest('[data-testid^="project-approval-approve-"]') !== null,
                  at,
                ),
              )
              .toBe(true)
          })
          expect(state.posts).toEqual(['approve'])
        })

        test(`${width}px, ${url}: the second tap beside a refusal approves nothing behind it`, async ({
          asSenior: page,
        }) => {
          test.slow()
          const state = await manyApprovals(page)
          await page.setViewportSize({ width, height: 700 })
          for (const gap of [100, 250, 450, 600]) {
            state.posts.length = 0
            await page.goto(url)
            const submit = await openRefusal(page)
            const { x } = await pointAtRest(submit)
            // The form of Home stands in the middle of the page and is higher than the sheet.
            const top = (await page.getByRole('dialog').boundingBox())!.y
            const y = Math.min(160, top - 24)
            const place = await approvalBehind(page, page.locator('body'), { x, y })
            const { heard, after, due } = await tapAgainAfterClose(submit, gap, place)
            const what = `${gap} ms after the close (really ${Math.round(after)})`
            expect.soft(heard, what).toBe(due)
            expect.soft(due ? [] : state.posts, what).toEqual([])
          }
        })
      }
  })

  for (const width of [320, 375]) {
    // Not Home: an answered card keeps its place there, and the next one is free until it moves.
    for (const place of ['/pending', '/projects?status=PENDING']) {
      test(`${width}px, ${place}: the next decision takes no press while it moves up`, async ({
        asSenior: page,
      }) => {
        const { left, posts } = await approvals(page)
        await page.route(new RegExp(`${API_RE}/projects(\\?.*)?$`), (r) =>
          r.request().method() === 'GET' ? giveList(r, left) : r.fallback(),
        )
        await page.route(new RegExp(`${API_RE}/pending(\\?.*)?$`), (r) =>
          jsonValid(r, pendingResponseSchema, { mine: left.map(pendingItem), proposedByMe: [] }),
        )
        await page.setViewportSize({ width, height: 800 })
        await page.goto(place)
        const second = page.getByTestId(answers(SECOND.id))
        await expect(second).toBeVisible()
        const early = pressEarly(page, answers(SECOND.id), answers(FIRST.id))
        await pressOnceRead(page.getByTestId(answers(FIRST.id)))
        await early
        expect(posts).toEqual([FIRST.id])
        await expect(second).not.toHaveAttribute('aria-disabled')
        await pressOnceRead(second)
        await expect.poll(() => posts).toEqual([FIRST.id, SECOND.id])
      })
    }
  }
})
